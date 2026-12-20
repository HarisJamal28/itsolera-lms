import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue } from '../lib/firebase.js';
import { evaluateCertificate } from '../lib/rules.js';
import { newCertificateId, CERT_ID_RE } from '../lib/ids.js';
import { appEnv } from '../config/env.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { emptyBody, id } from '../schemas/common.js';
import { buildCertificatePdf } from '../services/certificatePdf.js';
import { notify } from '../services/notifications.js';

const courseParams = z.object({ courseId: id });

/** Reads everything the eligibility check needs (about 5 + one read per quiz/assignment). */
async function loadEligibility(uid, courseId) {
  const d = db();
  const [enr, cur, prog, results, quizzes, assignments] = await Promise.all([
    d.doc(`enrollments/${uid}_${courseId}`).get(),
    d.doc(`courses/${courseId}/content/curriculum`).get(),
    d.doc(`progress/${uid}_${courseId}`).get(),
    d.doc(`results/${uid}_${courseId}`).get(),
    d.collection(`courses/${courseId}/quizzes`).where('published', '==', true).get(),
    d.collection(`courses/${courseId}/assignments`).where('published', '==', true).get(),
  ]);
  if (!enr.exists) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
  const lectureIds = cur.exists ? cur.data().sections.flatMap((s) => s.lectures.map((l) => l.id)) : [];
  const evaluation = evaluateCertificate({
    lectureIds, completedLectures: prog.data()?.completedLectures ?? [], results: results.data() ?? {},
    quizzes: quizzes.docs.map((q) => ({ id: q.id, title: q.data().title, required: q.data().required })),
    assessments: assignments.docs.map((a) => ({ id: a.id, title: a.data().title, kind: a.data().kind, required: a.data().required })),
  });
  return { enrollment: enr, evaluation };
}

export function register(router) {
  // Checklist for the Results / Certification screen.
  route(router, 'get', '/courses/:courseId/certificate/eligibility', ['student'], validate({ params: courseParams }), async (req, res) => {
    const { enrollment, evaluation } = await loadEligibility(req.user.uid, req.valid.params.courseId);
    res.json({ ...evaluation, certificateId: enrollment.data().certificateId ?? null });
  });

  // Issue (idempotent): returns the existing certificate if one was already issued.
  route(router, 'post', '/courses/:courseId/certificate', ['student'], limits.write,
    validate({ params: courseParams, body: emptyBody }), async (req, res) => {
      const { courseId } = req.valid.params;
      const uid = req.user.uid;
      const d = db();
      const { enrollment, evaluation } = await loadEligibility(uid, courseId);
      if (enrollment.data().certificateId) return res.json({ certificateId: enrollment.data().certificateId, alreadyIssued: true });
      if (!evaluation.eligible) throw new HttpError(409, 'not_eligible', 'Course requirements are not complete yet.', evaluation);

      const [userSnap, courseSnap] = await Promise.all([d.doc(`users/${uid}`).get(), d.doc(`courses/${courseId}`).get()]);
      const studentName = userSnap.data()?.displayName ?? enrollment.data().studentName;
      const course = courseSnap.data();

      for (let attempt = 0; attempt < 4; attempt++) {
        const certId = newCertificateId();
        try {
          await d.runTransaction(async (tx) => {
            const enrRef = enrollment.ref;
            const fresh = await tx.get(enrRef);
            if (fresh.data().certificateId) throw new HttpError(409, 'already_issued', 'A certificate was just issued.');
            const certRef = d.doc(`certificates/${certId}`);
            if ((await tx.get(certRef)).exists) { const e = new Error('collision'); e.collision = true; throw e; }
            tx.set(certRef, { userId: uid, courseId, studentName, courseTitle: course.title, instructorName: course.instructorName, issuedAt: FieldValue.serverTimestamp(), revoked: false, file: null });
            tx.set(d.doc(`certificateVerifications/${certId}`), { studentName, courseTitle: course.title, issuedAt: FieldValue.serverTimestamp(), revoked: false });
            tx.update(enrRef, { status: 'completed', completedAt: FieldValue.serverTimestamp(), certificateId: certId });
          });
          await notify([uid], { type: 'certificate', title: 'Certificate issued', body: course.title, link: '/student/certificates' });
          return res.status(201).json({ certificateId: certId, alreadyIssued: false });
        } catch (e) {
          if (e.collision) continue;
          if (e instanceof HttpError && e.code === 'already_issued') return res.json({ certificateId: (await enrollment.ref.get()).data().certificateId, alreadyIssued: true });
          throw e;
        }
      }
      throw new HttpError(500, 'certificate_id_collision', 'Could not generate a certificate ID. Please retry.');
    });

  // PDF is rendered on demand (no storage needed, so it works even if Supabase is down).
  route(router, 'get', '/certificates/:certId/pdf', ['student', 'instructor', 'admin'], limits.write,
    validate({ params: z.object({ certId: z.string().regex(CERT_ID_RE) }) }), async (req, res) => {
      const d = db();
      const snap = await d.doc(`certificates/${req.valid.params.certId}`).get();
      if (!snap.exists) throw notFound('Certificate');
      const c = snap.data();
      if (!(req.user.role === 'admin' || c.userId === req.user.uid)) throw new HttpError(403, 'forbidden', 'This is not your certificate.');
      if (c.revoked) throw new HttpError(410, 'certificate_revoked', 'This certificate has been revoked.');
      const settings = (await d.doc('settings/payment').get()).data() ?? {};
      const { publicSiteUrl } = appEnv();
      const bytes = await buildCertificatePdf({
        certificateId: snap.id, studentName: c.studentName, courseTitle: c.courseTitle, instructorName: c.instructorName,
        issuedAt: c.issuedAt.toDate(), verifyUrl: `${publicSiteUrl}/#/verify/${snap.id}`, signatory: settings.certificateSignatory,
      });
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="ITSolera-${snap.id}.pdf"`, 'Content-Length': String(bytes.length) });
      res.end(Buffer.from(bytes));
    });

  route(router, 'patch', '/admin/certificates/:certId', ['admin'],
    validate({ params: z.object({ certId: z.string().regex(CERT_ID_RE) }), body: z.object({ revoked: z.boolean() }).strict() }), async (req, res) => {
      const d = db();
      const { certId } = req.valid.params;
      const ref = d.doc(`certificates/${certId}`);
      if (!(await ref.get()).exists) throw notFound('Certificate');
      const batch = d.batch();
      batch.update(ref, { revoked: req.valid.body.revoked });
      batch.update(d.doc(`certificateVerifications/${certId}`), { revoked: req.valid.body.revoked });
      await batch.commit();
      res.json({ revoked: req.valid.body.revoked });
    });
}

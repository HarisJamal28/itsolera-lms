import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue, Timestamp } from '../lib/firebase.js';
import { overallScore } from '../lib/rules.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id, isoDate, httpsUrl, storagePath, fileName } from '../schemas/common.js';
import { getOwnedCourse } from '../services/access.js';
import { attachFile, tryAttachFile, deleteFileSafely } from '../services/files.js';
import { snapshotProgress } from '../services/progress.js';
import { notify } from '../services/notifications.js';
import { BUCKETS } from '../lib/uploadPolicy.js';

const courseParams = z.object({ courseId: id });
const assignmentParams = courseParams.extend({ assignmentId: id });

const base = {
  kind: z.enum(['assignment', 'project']),
  title: z.string().trim().min(2).max(150),
  description: z.string().trim().min(1).max(5000),
  dueAt: isoDate,
  maxPoints: z.number().int().min(1).max(1000),
  required: z.boolean(),
  allowLate: z.boolean(),
  published: z.boolean(),
};
const createBody = z.object({
  ...base,
  maxPoints: base.maxPoints.default(100), required: base.required.default(true),
  allowLate: base.allowLate.default(false), published: base.published.default(false),
  attachmentPath: storagePath.optional(), attachmentName: fileName.optional(),
}).strict().refine((o) => o.dueAt.getTime() > Date.now(), { message: 'dueAt must be in the future', path: ['dueAt'] });

const patchBody = z.object({
  title: base.title.optional(), description: base.description.optional(), dueAt: base.dueAt.optional(),
  maxPoints: base.maxPoints.optional(), required: base.required.optional(), allowLate: base.allowLate.optional(),
  published: base.published.optional(),
  attachmentPath: storagePath.optional(), attachmentName: fileName.optional(), removeAttachment: z.boolean().optional(),
}).strict().refine((o) => Object.keys(o).length > 0, 'Nothing to update');

const submitBody = z.object({
  path: storagePath.optional(), fileName: fileName.optional(), note: z.string().trim().max(2000).optional(),
}).strict().refine((o) => o.path || o.note, 'Send a file, a note, or both');

const gradeBody = z.object({ grade: z.number().min(0).max(1000), feedback: z.string().trim().max(2000).optional() }).strict();

// ---- sessions ----------------------------------------------------------------------------------
const sessionBase = {
  title: z.string().trim().min(2).max(150),
  startsAt: isoDate,
  durationMin: z.number().int().min(15).max(480),
  link: httpsUrl,
  notes: z.string().trim().max(1000).optional(),
};
const sessionCreate = z.object(sessionBase).strict().refine((o) => o.startsAt.getTime() > Date.now(), { message: 'startsAt must be in the future', path: ['startsAt'] });
const sessionPatch = z.object({
  title: sessionBase.title.optional(), startsAt: sessionBase.startsAt.optional(), durationMin: sessionBase.durationMin.optional(),
  link: sessionBase.link.optional(), notes: sessionBase.notes,
}).strict().refine((o) => Object.keys(o).length > 0, 'Nothing to update');

export function register(router) {
  // ===================== instructor: assignments & projects =======================================
  route(router, 'post', '/courses/:courseId/assignments', ['instructor'], limits.write,
    validate({ params: courseParams, body: createBody }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      const { attachmentPath, attachmentName, ...b } = req.valid.body;
      const d = db();
      const ref = d.collection(`courses/${course.id}/assignments`).doc();
      const warnings = [];
      let attachment = null;
      if (attachmentPath) {
        const r = await tryAttachFile({ purpose: 'assignment-attachment', path: attachmentPath, uid: req.user.uid, ctx: { courseId: course.id }, fileName: attachmentName });
        attachment = r.file; if (r.warning) warnings.push(`attachment_${r.warning}`);
      }
      const batch = d.batch();
      batch.set(ref, { ...b, dueAt: Timestamp.fromDate(b.dueAt), instructorId: req.user.uid, attachment, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      if (b.published) batch.update(course.ref, { assessmentIds: FieldValue.arrayUnion(ref.id) });
      await batch.commit();
      res.status(201).json({ id: ref.id, warnings });
    });

  route(router, 'patch', '/courses/:courseId/assignments/:assignmentId', ['instructor'], limits.write,
    validate({ params: assignmentParams, body: patchBody }), async (req, res) => {
      const { courseId, assignmentId } = req.valid.params;
      const course = await getOwnedCourse(courseId, req.user);
      const ref = db().doc(`courses/${courseId}/assignments/${assignmentId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Assignment');
      const { attachmentPath, attachmentName, removeAttachment, dueAt, ...rest } = req.valid.body;
      const update = { ...rest, updatedAt: FieldValue.serverTimestamp() };
      if (dueAt) update.dueAt = Timestamp.fromDate(dueAt);

      const warnings = [];
      let oldPath = null;
      if (attachmentPath) {
        const r = await tryAttachFile({ purpose: 'assignment-attachment', path: attachmentPath, uid: req.user.uid, ctx: { courseId }, fileName: attachmentName });
        if (r.file) { update.attachment = r.file; oldPath = snap.data().attachment?.path; } else warnings.push(`attachment_${r.warning}`);
      } else if (removeAttachment) { update.attachment = null; oldPath = snap.data().attachment?.path; }

      const batch = db().batch();
      batch.update(ref, update);
      if (rest.published !== undefined) batch.update(course.ref, { assessmentIds: rest.published ? FieldValue.arrayUnion(assignmentId) : FieldValue.arrayRemove(assignmentId) });
      await batch.commit();
      if (oldPath && oldPath !== update.attachment?.path) await deleteFileSafely(BUCKETS.private, oldPath);
      res.json({ ok: true, warnings });
    });

  route(router, 'delete', '/courses/:courseId/assignments/:assignmentId', ['instructor'], validate({ params: assignmentParams }), async (req, res) => {
    const { courseId, assignmentId } = req.valid.params;
    const course = await getOwnedCourse(courseId, req.user);
    const d = db();
    const ref = d.doc(`courses/${courseId}/assignments/${assignmentId}`);
    const snap = await ref.get();
    if (!snap.exists) throw notFound('Assignment');
    const used = await d.collection('submissions').where('assignmentId', '==', assignmentId).limit(1).get();
    if (!used.empty) throw new HttpError(409, 'has_submissions', 'Students have already submitted work. Unpublish it instead of deleting.');
    const batch = d.batch();
    batch.delete(ref);
    batch.update(course.ref, { assessmentIds: FieldValue.arrayRemove(assignmentId) });
    await batch.commit();
    await deleteFileSafely(BUCKETS.private, snap.data().attachment?.path);
    res.json({ deleted: true });
  });

  // ===================== student: submit / resubmit ===================================================
  route(router, 'put', '/courses/:courseId/assignments/:assignmentId/submission', ['student'], limits.write,
    validate({ params: assignmentParams, body: submitBody }), async (req, res) => {
      const { courseId, assignmentId } = req.valid.params;
      const { path, fileName: name, note } = req.valid.body;
      const uid = req.user.uid;
      const d = db();

      // Peek at the assignment (kind drives the allowed file types). Re-read inside the transaction below.
      const peek = await d.doc(`courses/${courseId}/assignments/${assignmentId}`).get();
      if (!peek.exists || peek.data().published !== true) throw notFound('Assignment');

      // Storage failure here must not lose the student's note: save without the file and tell the client.
      let file = null; let warning = null;
      if (path) {
        try { file = await attachFile({ purpose: 'submission', path, uid, ctx: { courseId, assignmentId, kind: peek.data().kind }, fileName: name }); }
        catch (e) { if (e instanceof HttpError && e.status === 503) warning = 'file_unavailable'; else throw e; }
      }
      if (!file && !note) throw new HttpError(503, 'storage_unavailable', 'Your file could not be saved right now. Please try again in a moment.');

      const out = await d.runTransaction(async (tx) => {
        const subRef = d.doc(`submissions/${assignmentId}_${uid}`);
        const resRef = d.doc(`results/${uid}_${courseId}`);
        const [enr, aSnap, sub, resSnap, courseSnap, progSnap] = await tx.getAll(
          d.doc(`enrollments/${uid}_${courseId}`), d.doc(`courses/${courseId}/assignments/${assignmentId}`), subRef, resRef,
          d.doc(`courses/${courseId}`), d.doc(`progress/${uid}_${courseId}`));
        if (!enr.exists) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
        if (!aSnap.exists || aSnap.data().published !== true) throw notFound('Assignment');
        const a = aSnap.data();
        const late = a.dueAt.toMillis() < Date.now();
        if (late && !a.allowLate) throw new HttpError(409, 'deadline_passed', 'The deadline for this assignment has passed.');
        if (sub.exists && sub.data().status === 'graded') throw new HttpError(409, 'already_graded', 'This work has already been graded and can no longer be changed.');

        const prev = sub.data();
        const keepOld = !file && prev?.file; // note-only update keeps the earlier file
        const nextFile = file ?? (keepOld ? prev.file : null);
        tx.set(subRef, {
          userId: uid, courseId, instructorId: a.instructorId, assignmentId, studentName: enr.data().studentName,
          file: nextFile, note: note ?? prev?.note ?? '', version: (prev?.version ?? 0) + 1, late,
          submittedAt: FieldValue.serverTimestamp(), status: 'submitted', grade: null, feedback: null, gradedAt: null,
        });
        const entry = { kind: a.kind, submitted: true, graded: false, grade: null, max: a.maxPoints };
        const merged = { ...(resSnap.data() ?? {}), assessments: { ...(resSnap.data()?.assessments ?? {}), [assignmentId]: entry } };
        tx.set(resRef, { userId: uid, courseId, instructorId: a.instructorId, assessments: { [assignmentId]: entry }, overallPercent: overallScore(merged), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.update(d.doc(`enrollments/${uid}_${courseId}`), { progress: snapshotProgress({ course: courseSnap.data(), progress: progSnap.data(), results: merged }) });
        return { oldPath: file && prev?.file?.path && prev.file.path !== file.path ? prev.file.path : null, version: (prev?.version ?? 0) + 1, late };
      });
      if (out.oldPath) await deleteFileSafely(BUCKETS.private, out.oldPath);
      res.json({ ok: true, version: out.version, late: out.late, fileSaved: !!file, warning });
    });

  // ===================== instructor: grade =============================================================
  route(router, 'post', '/submissions/:submissionId/grade', ['instructor'], limits.write,
    validate({ params: z.object({ submissionId: id }), body: gradeBody }), async (req, res) => {
      const d = db();
      const { submissionId } = req.valid.params;
      const { grade, feedback } = req.valid.body;
      const out = await d.runTransaction(async (tx) => {
        const subRef = d.doc(`submissions/${submissionId}`);
        const sub = await tx.get(subRef);
        if (!sub.exists) throw notFound('Submission');
        const s = sub.data();
        if (s.instructorId !== req.user.uid) throw new HttpError(403, 'forbidden', 'You do not manage this course.');
        const resRef = d.doc(`results/${s.userId}_${s.courseId}`);
        const [aSnap, resSnap] = await Promise.all([tx.get(d.doc(`courses/${s.courseId}/assignments/${s.assignmentId}`)), tx.get(resRef)]);
        if (!aSnap.exists) throw notFound('Assignment');
        const a = aSnap.data();
        if (grade > a.maxPoints) throw new HttpError(400, 'grade_too_high', `Grade cannot exceed ${a.maxPoints}.`);

        const entry = { kind: a.kind, submitted: true, graded: true, grade, max: a.maxPoints };
        const merged = { ...(resSnap.data() ?? {}), assessments: { ...(resSnap.data()?.assessments ?? {}), [s.assignmentId]: entry } };
        tx.update(subRef, { status: 'graded', grade, feedback: feedback ?? '', gradedAt: FieldValue.serverTimestamp(), gradedBy: req.user.uid });
        tx.set(resRef, { userId: s.userId, courseId: s.courseId, instructorId: s.instructorId, assessments: { [s.assignmentId]: entry }, overallPercent: overallScore(merged), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return { userId: s.userId, title: a.title, max: a.maxPoints };
      });
      await notify([out.userId], { type: 'graded', title: 'Your work was graded', body: `${out.title}: ${grade}/${out.max}`, link: '/student/results' });
      res.json({ status: 'graded', grade, max: out.max });
    });

  // ===================== instructor: class sessions (links only) ===========================================
  route(router, 'post', '/courses/:courseId/sessions', ['instructor'], limits.write,
    validate({ params: courseParams, body: sessionCreate }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      const b = req.valid.body;
      const ref = db().collection(`courses/${course.id}/sessions`).doc();
      await ref.set({ ...b, startsAt: Timestamp.fromDate(b.startsAt), notes: b.notes ?? '', instructorId: req.user.uid, status: 'scheduled', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      res.status(201).json({ id: ref.id });
    });

  route(router, 'patch', '/courses/:courseId/sessions/:sessionId', ['instructor'], limits.write,
    validate({ params: courseParams.extend({ sessionId: id }), body: sessionPatch }), async (req, res) => {
      const { courseId, sessionId } = req.valid.params;
      await getOwnedCourse(courseId, req.user);
      const ref = db().doc(`courses/${courseId}/sessions/${sessionId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Session');
      if (snap.data().status === 'cancelled') throw new HttpError(409, 'session_cancelled', 'A cancelled session cannot be edited.');
      const { startsAt, ...rest } = req.valid.body;
      await ref.update({ ...rest, ...(startsAt ? { startsAt: Timestamp.fromDate(startsAt) } : {}), updatedAt: FieldValue.serverTimestamp() });
      res.json({ ok: true });
    });

  // DELETE = cancel: students still see it marked cancelled.
  route(router, 'delete', '/courses/:courseId/sessions/:sessionId', ['instructor'],
    validate({ params: courseParams.extend({ sessionId: id }) }), async (req, res) => {
      const { courseId, sessionId } = req.valid.params;
      await getOwnedCourse(courseId, req.user);
      const ref = db().doc(`courses/${courseId}/sessions/${sessionId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Session');
      await ref.update({ status: 'cancelled', cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      res.json({ status: 'cancelled' });
    });
}

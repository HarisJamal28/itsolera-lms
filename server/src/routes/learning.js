import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue, Timestamp } from '../lib/firebase.js';
import { scoreQuiz, overallScore } from '../lib/rules.js';
import { serialize } from '../lib/serialize.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id } from '../schemas/common.js';
import { getOwnedCourse } from '../services/access.js';
import { snapshotProgress } from '../services/progress.js';

const courseParams = z.object({ courseId: id });
const quizParams = courseParams.extend({ quizId: id });

const questionSchema = z.object({
  text: z.string().trim().min(1).max(500),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(6),
  correctIndex: z.number().int().min(0),
  explanation: z.string().trim().max(500).optional(),
}).strict().refine((q) => q.correctIndex < q.options.length, { message: 'correctIndex is out of range', path: ['correctIndex'] });

const quizBody = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  timeLimitMin: z.number().int().min(1).max(180).nullable().optional(),
  maxAttempts: z.number().int().min(1).max(5).default(2),
  passPercent: z.number().int().min(1).max(100).default(60),
  required: z.boolean().default(true),
  published: z.boolean().default(false),
  questions: z.array(questionSchema).min(1).max(100),
}).strict();

const GRACE_MS = 60_000; // network slack on timed quizzes

function buildQuiz(b, instructorId, version) {
  const questions = b.questions.map((q, i) => ({ id: `q${i + 1}`, text: q.text, options: q.options }));
  const answers = Object.fromEntries(b.questions.map((q, i) => [`q${i + 1}`, q.correctIndex]));
  const explanations = Object.fromEntries(b.questions.map((q, i) => [`q${i + 1}`, q.explanation ?? '']));
  return {
    quiz: {
      instructorId, title: b.title, description: b.description ?? '', timeLimitMin: b.timeLimitMin ?? null,
      maxAttempts: b.maxAttempts, passPercent: b.passPercent, required: b.required, published: b.published,
      version, questions, questionCount: questions.length,
    },
    key: { instructorId, answers, explanations },
  };
}

export function register(router) {
  // ====================== lecture progress ==========================================================
  route(router, 'post', '/progress/:courseId/lectures/:lectureId', ['student'], limits.write,
    validate({ params: courseParams.extend({ lectureId: id }), body: z.object({ completed: z.boolean() }).strict() }), async (req, res) => {
      const { courseId, lectureId } = req.valid.params;
      const { completed } = req.valid.body;
      const uid = req.user.uid;
      const d = db();
      const out = await d.runTransaction(async (tx) => {
        const enrRef = d.doc(`enrollments/${uid}_${courseId}`);
        const progRef = d.doc(`progress/${uid}_${courseId}`);
        const [enr, cur, prog, resSnap, courseSnap] = await tx.getAll(
          enrRef, d.doc(`courses/${courseId}/content/curriculum`), progRef, d.doc(`results/${uid}_${courseId}`), d.doc(`courses/${courseId}`));
        if (!enr.exists) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
        if (!cur.exists) throw notFound('Curriculum');
        const lectureIds = cur.data().sections.flatMap((s) => s.lectures.map((l) => l.id));
        if (!lectureIds.includes(lectureId)) throw new HttpError(404, 'lecture_not_found', 'Lecture not found.');

        const done = new Set(prog.data()?.completedLectures ?? []);
        if (completed) done.add(lectureId); else done.delete(lectureId);
        const completedLectures = [...done].filter((x) => lectureIds.includes(x)); // prune lectures removed since
        const course = { ...courseSnap.data(), lectureCount: lectureIds.length };
        const snapshot = snapshotProgress({ course, progress: { completedLectures }, results: resSnap.data() });

        tx.set(progRef, {
          userId: uid, courseId, instructorId: course.instructorId, completedLectures, lastLectureId: lectureId,
          ...(prog.exists ? {} : { createdAt: FieldValue.serverTimestamp() }), updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        tx.update(enrRef, { progress: snapshot });
        return { percent: snapshot.percent, lecturesDone: snapshot.lecturesDone, lecturesTotal: lectureIds.length, completedLectures };
      });
      res.json(out);
    });

  // ====================== quiz authoring (instructor) =================================================
  route(router, 'post', '/courses/:courseId/quizzes', ['instructor'], limits.write,
    validate({ params: courseParams, body: quizBody }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      const d = db();
      const ref = d.collection(`courses/${course.id}/quizzes`).doc();
      const { quiz, key } = buildQuiz(req.valid.body, req.user.uid, 1);
      const batch = d.batch();
      batch.set(ref, { ...quiz, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      batch.set(d.doc(`quizKeys/${ref.id}`), { ...key, courseId: course.id, updatedAt: FieldValue.serverTimestamp() });
      if (quiz.published) batch.update(course.ref, { quizIds: FieldValue.arrayUnion(ref.id) });
      await batch.commit();
      res.status(201).json({ id: ref.id, questionCount: quiz.questionCount });
    });

  route(router, 'put', '/courses/:courseId/quizzes/:quizId', ['instructor'], limits.write,
    validate({ params: quizParams, body: quizBody }), async (req, res) => {
      const { courseId, quizId } = req.valid.params;
      const course = await getOwnedCourse(courseId, req.user);
      const d = db();
      const ref = d.doc(`courses/${courseId}/quizzes/${quizId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Quiz');
      const { quiz, key } = buildQuiz(req.valid.body, req.user.uid, (snap.data().version ?? 1) + 1);
      const batch = d.batch();
      batch.update(ref, { ...quiz, updatedAt: FieldValue.serverTimestamp() });
      batch.set(d.doc(`quizKeys/${quizId}`), { ...key, courseId, updatedAt: FieldValue.serverTimestamp() });
      batch.update(course.ref, { quizIds: quiz.published ? FieldValue.arrayUnion(quizId) : FieldValue.arrayRemove(quizId) });
      await batch.commit();
      res.json({ ok: true, version: quiz.version });
    });

  route(router, 'delete', '/courses/:courseId/quizzes/:quizId', ['instructor'], validate({ params: quizParams }), async (req, res) => {
    const { courseId, quizId } = req.valid.params;
    const course = await getOwnedCourse(courseId, req.user);
    const d = db();
    const used = await d.collection('quizAttempts').where('quizId', '==', quizId).limit(1).get();
    if (!used.empty) throw new HttpError(409, 'has_attempts', 'Students have already attempted this quiz. Unpublish it instead of deleting.');
    const batch = d.batch();
    batch.delete(d.doc(`courses/${courseId}/quizzes/${quizId}`));
    batch.delete(d.doc(`quizKeys/${quizId}`));
    batch.update(course.ref, { quizIds: FieldValue.arrayRemove(quizId) });
    await batch.commit();
    res.json({ deleted: true });
  });

  // Only the owning instructor can see the answer key (clients can never read /quizKeys directly).
  route(router, 'get', '/courses/:courseId/quizzes/:quizId/key', ['instructor'], validate({ params: quizParams }), async (req, res) => {
    const { courseId, quizId } = req.valid.params;
    await getOwnedCourse(courseId, req.user);
    const k = await db().doc(`quizKeys/${quizId}`).get();
    if (!k.exists || k.data().courseId !== courseId) throw notFound('Quiz key');
    res.json({ answers: k.data().answers, explanations: k.data().explanations });
  });

  // ====================== taking a quiz (student) ======================================================
  route(router, 'post', '/courses/:courseId/quizzes/:quizId/attempts', ['student'], limits.write,
    validate({ params: quizParams, body: z.object({}).strict() }), async (req, res) => {
      const { courseId, quizId } = req.valid.params;
      const uid = req.user.uid;
      const d = db();
      const out = await d.runTransaction(async (tx) => {
        const [enr, quizSnap] = await tx.getAll(d.doc(`enrollments/${uid}_${courseId}`), d.doc(`courses/${courseId}/quizzes/${quizId}`));
        if (!enr.exists) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
        if (!quizSnap.exists || quizSnap.data().published !== true) throw notFound('Quiz');
        const quiz = quizSnap.data();
        const prior = await tx.get(d.collection('quizAttempts').where('userId', '==', uid).where('quizId', '==', quizId).limit(10));
        const now = Date.now();

        // Resume an attempt that is still open instead of burning another one.
        const open = prior.docs.find((a) => a.data().submittedAt == null && (!a.data().expiresAt || a.data().expiresAt.toMillis() >= now));
        if (open) {
          return { attemptId: open.id, attemptNo: open.data().attemptNo, expiresAt: open.data().expiresAt ?? null, resumed: true, quiz, attemptsLeft: quiz.maxAttempts - prior.size };
        }
        if (prior.size >= quiz.maxAttempts) throw new HttpError(409, 'attempt_limit', 'You have used all attempts for this quiz.', { maxAttempts: quiz.maxAttempts });

        const ref = d.collection('quizAttempts').doc();
        const expiresAt = quiz.timeLimitMin ? Timestamp.fromMillis(now + quiz.timeLimitMin * 60_000 + GRACE_MS) : null;
        tx.set(ref, {
          userId: uid, courseId, quizId, instructorId: quiz.instructorId, attemptNo: prior.size + 1, quizVersion: quiz.version ?? 1,
          startedAt: FieldValue.serverTimestamp(), expiresAt, submittedAt: null, answers: null, score: null, percent: null, passed: null,
        });
        return { attemptId: ref.id, attemptNo: prior.size + 1, expiresAt, resumed: false, quiz, attemptsLeft: quiz.maxAttempts - prior.size - 1 };
      });
      res.status(out.resumed ? 200 : 201).json(serialize({
        attemptId: out.attemptId, attemptNo: out.attemptNo, resumed: out.resumed, expiresAt: out.expiresAt,
        timeLimitMin: out.quiz.timeLimitMin, attemptsLeft: out.attemptsLeft, title: out.quiz.title, questions: out.quiz.questions,
      }));
    });

  route(router, 'post', '/courses/:courseId/quizzes/:quizId/attempts/:attemptId/submit', ['student'], limits.write,
    validate({
      params: quizParams.extend({ attemptId: id }),
      body: z.object({ answers: z.record(z.string().max(20), z.number().int().min(0).max(5)) }).strict(),
    }), async (req, res) => {
      const { courseId, quizId, attemptId } = req.valid.params;
      const uid = req.user.uid;
      const d = db();
      const out = await d.runTransaction(async (tx) => {
        const attRef = d.doc(`quizAttempts/${attemptId}`);
        const resRef = d.doc(`results/${uid}_${courseId}`);
        const [att, quizSnap, keySnap, resSnap, courseSnap, progSnap] = await tx.getAll(
          attRef, d.doc(`courses/${courseId}/quizzes/${quizId}`), d.doc(`quizKeys/${quizId}`), resRef, d.doc(`courses/${courseId}`), d.doc(`progress/${uid}_${courseId}`));
        if (!att.exists || att.data().userId !== uid || att.data().quizId !== quizId) throw notFound('Attempt');
        if (att.data().submittedAt != null) throw new HttpError(409, 'already_submitted', 'This attempt was already submitted.');
        if (!quizSnap.exists || !keySnap.exists) throw notFound('Quiz');
        const quiz = quizSnap.data();
        const expired = att.data().expiresAt && att.data().expiresAt.toMillis() < Date.now();

        const scored = expired ? { correct: 0, total: quiz.questions.length, percent: 0, detail: quiz.questions.map((q) => ({ questionId: q.id, correct: false })) }
          : scoreQuiz(quiz.questions, keySnap.data().answers, req.valid.body.answers);
        const passed = !expired && scored.percent >= quiz.passPercent;

        const prev = resSnap.data()?.quizzes?.[quizId] ?? {};
        const entry = { best: Math.max(prev.best ?? 0, scored.percent), attempts: Math.max(prev.attempts ?? 0, att.data().attemptNo), passed: !!(prev.passed || passed), lastAt: Timestamp.now() };
        const merged = { ...(resSnap.data() ?? {}), quizzes: { ...(resSnap.data()?.quizzes ?? {}), [quizId]: entry } };

        tx.update(attRef, { submittedAt: FieldValue.serverTimestamp(), answers: req.valid.body.answers, score: scored.correct, percent: scored.percent, passed, expired: !!expired });
        tx.set(resRef, { userId: uid, courseId, instructorId: quiz.instructorId, quizzes: { [quizId]: entry }, overallPercent: overallScore(merged), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.update(d.doc(`enrollments/${uid}_${courseId}`), { progress: snapshotProgress({ course: courseSnap.data(), progress: progSnap.data(), results: merged }) });

        const attemptsLeft = quiz.maxAttempts - att.data().attemptNo;
        const reveal = passed || attemptsLeft <= 0;
        const detail = scored.detail.map((x) => ({
          ...x, ...(reveal ? { correctIndex: keySnap.data().answers[x.questionId], explanation: keySnap.data().explanations?.[x.questionId] || null } : {}),
        }));
        return { expired: !!expired, score: scored.correct, total: scored.total, percent: scored.percent, passed, passPercent: quiz.passPercent, attemptsLeft, bestPercent: entry.best, detail };
      });
      res.json(out);
    });
}

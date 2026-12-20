import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue } from '../lib/firebase.js';
import { applyRating } from '../lib/rules.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id } from '../schemas/common.js';

const reviewBody = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional() }).strict();

/** Adjust course + instructor aggregates inside a transaction. oldRating/newRating = null means "not counted". */
function writeAggregates(tx, d, course, courseRef, oldRating, newRating) {
  const next = applyRating({ sum: course.ratingSum, count: course.ratingCount }, oldRating, newRating);
  tx.update(courseRef, next);
  const delta = (newRating ?? 0) - (oldRating ?? 0);
  const countDelta = (newRating != null ? 1 : 0) - (oldRating != null ? 1 : 0);
  tx.update(d.doc(`users/${course.instructorId}`), { 'stats.ratingSum': FieldValue.increment(delta), 'stats.ratingCount': FieldValue.increment(countDelta) });
}

export function register(router) {
  // Only students who COMPLETED the course (certificate issued) can rate it. One review each; editing replaces it.
  route(router, 'post', '/courses/:courseId/reviews', ['student'], limits.write,
    validate({ params: z.object({ courseId: id }), body: reviewBody }), async (req, res) => {
      const { courseId } = req.valid.params;
      const uid = req.user.uid;
      const d = db();
      const studentName = (await d.doc(`users/${uid}`).get()).data()?.displayName ?? '';
      const out = await d.runTransaction(async (tx) => {
        const revRef = d.doc(`reviews/${courseId}_${uid}`);
        const courseRef = d.doc(`courses/${courseId}`);
        const [enr, rev, courseSnap] = await tx.getAll(d.doc(`enrollments/${uid}_${courseId}`), revRef, courseRef);
        if (!enr.exists) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
        if (enr.data().status !== 'completed') throw new HttpError(403, 'not_completed', 'Finish the course before reviewing it.');
        if (!courseSnap.exists) throw notFound('Course');
        const counted = rev.exists && rev.data().hidden !== true ? rev.data().rating : null; // hidden reviews are not in the totals
        const { rating, comment } = req.valid.body;
        tx.set(revRef, {
          courseId, userId: uid, studentName, rating, comment: comment ?? '',
          hidden: rev.exists ? rev.data().hidden : false,
          createdAt: rev.exists ? rev.data().createdAt : FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        if (!(rev.exists && rev.data().hidden === true)) writeAggregates(tx, d, courseSnap.data(), courseRef, counted, rating);
        return { updated: rev.exists };
      });
      res.status(out.updated ? 200 : 201).json({ ok: true, updated: out.updated });
    });

  route(router, 'patch', '/admin/reviews/:reviewId', ['admin'],
    validate({ params: z.object({ reviewId: id }), body: z.object({ hidden: z.boolean() }).strict() }), async (req, res) => {
      const d = db();
      const { hidden } = req.valid.body;
      await d.runTransaction(async (tx) => {
        const revRef = d.doc(`reviews/${req.valid.params.reviewId}`);
        const rev = await tx.get(revRef);
        if (!rev.exists) throw notFound('Review');
        const r = rev.data();
        if ((r.hidden === true) === hidden) return; // nothing to change
        const courseRef = d.doc(`courses/${r.courseId}`);
        const courseSnap = await tx.get(courseRef);
        tx.update(revRef, { hidden, moderatedBy: req.user.uid, updatedAt: FieldValue.serverTimestamp() });
        if (courseSnap.exists) writeAggregates(tx, d, courseSnap.data(), courseRef, hidden ? r.rating : null, hidden ? null : r.rating);
      });
      res.json({ hidden });
    });
}

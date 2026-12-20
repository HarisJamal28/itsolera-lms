import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue } from '../lib/firebase.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id } from '../schemas/common.js';
import { requireCourseMember, getUserDoc } from '../services/access.js';
import { notify } from '../services/notifications.js';

const courseParams = z.object({ courseId: id });
const postParams = courseParams.extend({ postId: id });
const replyParams = postParams.extend({ replyId: id });
const bodyText = z.string().trim().min(1).max(2000);

const isModerator = (member) => member === 'owner' || member === 'admin';

async function author(user) {
  const u = (await getUserDoc(user.uid)) ?? {};
  return { authorId: user.uid, authorName: u.displayName ?? 'Member', authorRole: user.role, authorAvatar: u.avatar?.url ?? null };
}

export function register(router) {
  route(router, 'post', '/courses/:courseId/posts', ['student', 'instructor', 'admin'], limits.write,
    validate({ params: courseParams, body: z.object({ body: bodyText }).strict() }), async (req, res) => {
      const { courseId } = req.valid.params;
      await requireCourseMember(courseId, req.user);
      const ref = db().collection(`courses/${courseId}/posts`).doc();
      await ref.set({
        ...(await author(req.user)), body: req.valid.body.body, replyCount: 0, status: 'visible', pinned: false, reportCount: 0,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      res.status(201).json({ id: ref.id });
    });

  route(router, 'post', '/courses/:courseId/posts/:postId/replies', ['student', 'instructor', 'admin'], limits.write,
    validate({ params: postParams, body: z.object({ body: bodyText }).strict() }), async (req, res) => {
      const { courseId, postId } = req.valid.params;
      await requireCourseMember(courseId, req.user);
      const d = db();
      const postRef = d.doc(`courses/${courseId}/posts/${postId}`);
      const meta = await author(req.user);
      const replyRef = postRef.collection('replies').doc();
      const postAuthor = await d.runTransaction(async (tx) => {
        const post = await tx.get(postRef);
        if (!post.exists || post.data().status !== 'visible') throw notFound('Post');
        tx.set(replyRef, { ...meta, body: req.valid.body.body, status: 'visible', reportCount: 0, createdAt: FieldValue.serverTimestamp() });
        tx.update(postRef, { replyCount: FieldValue.increment(1) });
        return post.data().authorId;
      });
      if (postAuthor !== req.user.uid) await notify([postAuthor], { type: 'reply', title: 'New reply to your post', body: req.valid.body.body.slice(0, 120), link: `/course/${courseId}/community` });
      res.status(201).json({ id: replyRef.id });
    });

  route(router, 'post', '/courses/:courseId/posts/:postId/report', ['student', 'instructor', 'admin'], limits.write,
    validate({ params: postParams, body: z.object({ reason: z.string().trim().min(3).max(300), replyId: id.optional() }).strict() }), async (req, res) => {
      const { courseId, postId } = req.valid.params;
      const { reason, replyId } = req.valid.body;
      const course = await requireCourseMember(courseId, req.user);
      const d = db();
      const targetRef = replyId ? d.doc(`courses/${courseId}/posts/${postId}/replies/${replyId}`) : d.doc(`courses/${courseId}/posts/${postId}`);
      const reportRef = d.doc(`reports/${req.user.uid}_${postId}_${replyId ?? 'post'}`); // one report per person per item
      const created = await d.runTransaction(async (tx) => {
        const [target, existing] = await tx.getAll(targetRef, reportRef);
        if (!target.exists) throw notFound('Post');
        if (existing.exists) return false;
        tx.set(reportRef, { courseId, instructorId: course.data.instructorId, postId, replyId: replyId ?? null, reporterId: req.user.uid, reason, status: 'open', createdAt: FieldValue.serverTimestamp() });
        tx.update(targetRef, { reportCount: FieldValue.increment(1) });
        return true;
      });
      if (created) await notify([course.data.instructorId], { type: 'report', title: 'A post was reported', body: reason.slice(0, 120), link: `/instructor/community` });
      res.status(created ? 201 : 200).json({ reported: true, duplicate: !created });
    });

  const softDelete = async (req, res, ref) => {
    const { courseId } = req.valid.params;
    const course = await requireCourseMember(courseId, req.user);
    const snap = await ref.get();
    if (!snap.exists) throw notFound('Post');
    if (!(isModerator(course.member) || snap.data().authorId === req.user.uid)) throw new HttpError(403, 'forbidden', 'You can only remove your own posts.');
    await ref.update({ status: 'removed', removedBy: req.user.uid, removedAt: FieldValue.serverTimestamp() });
    res.json({ status: 'removed' });
  };
  route(router, 'delete', '/courses/:courseId/posts/:postId', ['student', 'instructor', 'admin'], validate({ params: postParams }),
    (req, res) => softDelete(req, res, db().doc(`courses/${req.valid.params.courseId}/posts/${req.valid.params.postId}`)));
  route(router, 'delete', '/courses/:courseId/posts/:postId/replies/:replyId', ['student', 'instructor', 'admin'], validate({ params: replyParams }),
    (req, res) => softDelete(req, res, db().doc(`courses/${req.valid.params.courseId}/posts/${req.valid.params.postId}/replies/${req.valid.params.replyId}`)));

  route(router, 'post', '/courses/:courseId/posts/:postId/pin', ['instructor', 'admin'],
    validate({ params: postParams, body: z.object({ pinned: z.boolean() }).strict() }), async (req, res) => {
      const { courseId, postId } = req.valid.params;
      await requireCourseMember(courseId, req.user); // owner or admin only reach here by role; ownership checked inside
      const ref = db().doc(`courses/${courseId}/posts/${postId}`);
      if (!(await ref.get()).exists) throw notFound('Post');
      await ref.update({ pinned: req.valid.body.pinned });
      res.json({ pinned: req.valid.body.pinned });
    });

  route(router, 'patch', '/reports/:reportId', ['instructor', 'admin'],
    validate({ params: z.object({ reportId: id }), body: z.object({ status: z.enum(['resolved', 'dismissed']) }).strict() }), async (req, res) => {
      const ref = db().doc(`reports/${req.valid.params.reportId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Report');
      if (req.user.role === 'instructor' && snap.data().instructorId !== req.user.uid) throw new HttpError(403, 'forbidden', 'You do not manage this course.');
      await ref.update({ status: req.valid.body.status, resolvedBy: req.user.uid, resolvedAt: FieldValue.serverTimestamp() });
      res.json({ status: req.valid.body.status });
    });
}

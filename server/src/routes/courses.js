import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue } from '../lib/firebase.js';
import { parseVideoUrl } from '../lib/video.js';
import { shortId } from '../lib/ids.js';
import { canTransitionCourse } from '../lib/rules.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { emptyBody, id, storagePath, fileName } from '../schemas/common.js';
import { getCourse, getOwnedCourse, getUserDoc } from '../services/access.js';
import { tryAttachFile, deleteFileSafely } from '../services/files.js';
import { notify, notifyAdmins } from '../services/notifications.js';
import { BUCKETS } from '../lib/uploadPolicy.js';

const fields = {
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  level: z.enum(['Beginner', 'Intermediate', 'Advanced']),
  categoryId: id,
  language: z.string().trim().min(2).max(40),
  duration: z.string().trim().min(1).max(40),
  price: z.number().min(0).max(10_000_000),
  discountPrice: z.number().min(0).max(10_000_000).nullable().optional(),
};
const discountOk = (o) => o.discountPrice == null || o.price == null || o.discountPrice < o.price;

const createBody = z.object({ ...fields, thumbnailPath: storagePath.optional(), thumbnailName: fileName.optional() })
  .strict().refine(discountOk, { message: 'discountPrice must be lower than price', path: ['discountPrice'] });

const patchBody = z.object({
  title: fields.title.optional(), description: fields.description.optional(), level: fields.level.optional(),
  categoryId: fields.categoryId.optional(), language: fields.language.optional(), duration: fields.duration.optional(),
  price: fields.price.optional(), discountPrice: fields.discountPrice,
  thumbnailPath: storagePath.optional(), thumbnailName: fileName.optional(), removeThumbnail: z.boolean().optional(),
}).strict().refine((o) => Object.keys(o).length > 0, 'Nothing to update')
  .refine(discountOk, { message: 'discountPrice must be lower than price', path: ['discountPrice'] });

const lectureSchema = z.object({
  id: id.optional(),
  title: z.string().trim().min(1).max(150),
  url: z.string().trim().max(300),
  minutes: z.number().int().min(0).max(600).optional(),
  preview: z.boolean().optional(),
}).strict();
const sectionSchema = z.object({ id: id.optional(), title: z.string().trim().min(1).max(150), lectures: z.array(lectureSchema).max(100) }).strict();
const curriculumBody = z.object({ sections: z.array(sectionSchema).max(50) }).strict()
  .refine((o) => o.sections.reduce((n, s) => n + s.lectures.length, 0) <= 300, 'A course can have at most 300 lectures');

const statusBody = z.object({
  status: z.enum(['accepted', 'rejected', 'disabled']),
  reason: z.string().trim().min(3).max(500).optional(),
}).strict().refine((o) => o.status !== 'rejected' || !!o.reason, { message: 'A reason is required when rejecting', path: ['reason'] });

/** Course edits that change what students buy send an accepted course back to review. */
const REAPPROVAL_FIELDS = ['title', 'price', 'discountPrice'];

async function syncCourseTitle(courseId, title) {
  const d = db();
  try {
    for (let pass = 0; pass < 5; pass++) {
      const snap = await d.collection('enrollments').where('courseId', '==', courseId).limit(400).get();
      const stale = snap.docs.filter((s) => s.data().courseTitle !== title);
      if (!stale.length) return;
      const batch = d.batch();
      stale.forEach((s) => batch.update(s.ref, { courseTitle: title }));
      await batch.commit();
      if (snap.size < 400) return;
    }
  } catch (e) { console.error('[courses] title sync failed:', e.message); }
}

export function register(router) {
  // ---- instructor: create (always starts Pending) -------------------------------------------
  route(router, 'post', '/courses', ['instructor'], limits.write, validate({ body: createBody }), async (req, res) => {
    const { uid } = req.user;
    const b = req.valid.body;
    const d = db();
    if (!(await d.doc(`categories/${b.categoryId}`).get()).exists) throw new HttpError(400, 'invalid_category', 'Choose a valid category.');
    const user = (await getUserDoc(uid)) ?? {};
    const ref = d.collection('courses').doc();

    const warnings = [];
    let thumbnail = null;
    if (b.thumbnailPath) {
      const r = await tryAttachFile({ purpose: 'course-thumbnail', path: b.thumbnailPath, uid, fileName: b.thumbnailName });
      thumbnail = r.file;
      if (r.warning) warnings.push(`thumbnail_${r.warning}`);
    }

    await ref.set({
      instructorId: uid, instructorName: user.displayName ?? '', instructorAvatar: user.avatar?.url ?? null,
      title: b.title, titleLower: b.title.toLowerCase(), description: b.description, level: b.level,
      categoryId: b.categoryId, language: b.language, duration: b.duration,
      price: b.price, discountPrice: b.discountPrice ?? null, thumbnail,
      status: 'pending', rejectionReason: null, featured: false,
      lectureCount: 0, quizIds: [], assessmentIds: [], enrollmentCount: 0,
      ratingSum: 0, ratingCount: 0, ratingAvg: 0,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    await notifyAdmins({ type: 'course_pending', title: 'New course awaiting approval', body: b.title, link: '/admin/approvals' });
    res.status(201).json({ id: ref.id, status: 'pending', warnings });
  });

  // ---- instructor: edit -----------------------------------------------------------------------
  route(router, 'patch', '/courses/:courseId', ['instructor'], limits.write,
    validate({ params: z.object({ courseId: id }), body: patchBody }), async (req, res) => {
      const { uid } = req.user;
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      const { thumbnailPath, thumbnailName, removeThumbnail, ...rest } = req.valid.body;
      const d = db();
      if (rest.categoryId && !(await d.doc(`categories/${rest.categoryId}`).get()).exists) throw new HttpError(400, 'invalid_category', 'Choose a valid category.');

      const nextPrice = rest.price ?? course.data.price;
      const nextDiscount = rest.discountPrice !== undefined ? rest.discountPrice : course.data.discountPrice;
      if (nextDiscount != null && nextDiscount >= nextPrice) throw new HttpError(400, 'validation_error', 'discountPrice must be lower than price.');

      const update = { ...rest, updatedAt: FieldValue.serverTimestamp() };
      if (rest.title) update.titleLower = rest.title.toLowerCase();

      const warnings = [];
      let oldThumb = null;
      if (thumbnailPath) {
        const r = await tryAttachFile({ purpose: 'course-thumbnail', path: thumbnailPath, uid, fileName: thumbnailName });
        if (r.file) { update.thumbnail = r.file; oldThumb = course.data.thumbnail?.path; } else warnings.push(`thumbnail_${r.warning}`);
      } else if (removeThumbnail) { update.thumbnail = null; oldThumb = course.data.thumbnail?.path; }

      let backToPending = false;
      const changed = REAPPROVAL_FIELDS.some((f) => rest[f] !== undefined && JSON.stringify(rest[f]) !== JSON.stringify(course.data[f]));
      if (course.data.status === 'accepted' && changed) {
        update.status = 'pending'; update.rejectionReason = null; backToPending = true;
        await d.doc(`users/${uid}`).update({ 'stats.courses': FieldValue.increment(-1) });
      }
      await course.ref.update(update);
      if (oldThumb && oldThumb !== update.thumbnail?.path) await deleteFileSafely(BUCKETS.public, oldThumb);
      if (rest.title && rest.title !== course.data.title) await syncCourseTitle(course.id, rest.title);
      if (backToPending) await notifyAdmins({ type: 'course_pending', title: 'Course changed, needs re-approval', body: update.title ?? course.data.title, link: '/admin/approvals' });
      res.json({ ok: true, status: update.status ?? course.data.status, backToPending, warnings });
    });

  // ---- instructor: resubmit after rejection ---------------------------------------------------
  route(router, 'post', '/courses/:courseId/submit', ['instructor'],
    validate({ params: z.object({ courseId: id }), body: emptyBody }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      if (course.data.status !== 'rejected') throw new HttpError(409, 'not_rejected', 'Only rejected courses can be resubmitted.');
      await course.ref.update({ status: 'pending', rejectionReason: null, updatedAt: FieldValue.serverTimestamp() });
      await notifyAdmins({ type: 'course_pending', title: 'Course resubmitted', body: course.data.title, link: '/admin/approvals' });
      res.json({ status: 'pending' });
    });

  // ---- instructor: curriculum (sections + lectures) ---------------------------------------------
  route(router, 'put', '/courses/:courseId/curriculum', ['instructor'], limits.write,
    validate({ params: z.object({ courseId: id }), body: curriculumBody }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user);
      const seen = new Set();
      const uniq = (given) => { let v = given && !seen.has(given) ? given : shortId(); while (seen.has(v)) v = shortId(); seen.add(v); return v; };
      let total = 0;
      const sections = req.valid.body.sections.map((s, si) => ({
        id: uniq(s.id), title: s.title, order: si,
        lectures: s.lectures.map((l, li) => {
          const v = parseVideoUrl(l.url);
          if (!v) throw new HttpError(400, 'invalid_video_url', `Lecture "${l.title}": only YouTube or Vimeo links are allowed.`, [{ path: `sections.${si}.lectures.${li}.url` }]);
          total += 1;
          return { id: uniq(l.id), title: l.title, order: li, url: l.url, provider: v.provider, videoId: v.videoId, ...(v.hash ? { hash: v.hash } : {}), minutes: l.minutes ?? 0, preview: l.preview ?? false };
        }),
      }));
      const d = db();
      const batch = d.batch();
      batch.set(d.doc(`courses/${course.id}/content/curriculum`), { sections, updatedAt: FieldValue.serverTimestamp() });
      batch.update(course.ref, { lectureCount: total, updatedAt: FieldValue.serverTimestamp() });
      await batch.commit();
      res.json({ sections, lectureCount: total });
    });

  // ---- instructor/admin: delete (only when nobody is enrolled) ------------------------------------
  route(router, 'delete', '/courses/:courseId', ['instructor', 'admin'],
    validate({ params: z.object({ courseId: id }) }), async (req, res) => {
      const course = await getOwnedCourse(req.valid.params.courseId, req.user, { allowAdmin: true, allowDisabled: true });
      const d = db();
      const enrolled = (await d.collection('enrollments').where('courseId', '==', course.id).count().get()).data().count;
      if (enrolled > 0) throw new HttpError(409, 'has_enrollments', 'This course has enrolled students. Disable it instead of deleting.');

      const [quizzes, assignments] = await Promise.all([
        d.collection(`courses/${course.id}/quizzes`).get(),
        d.collection(`courses/${course.id}/assignments`).get(),
      ]);
      const keys = d.batch();
      quizzes.docs.forEach((q) => keys.delete(d.doc(`quizKeys/${q.id}`)));
      if (!quizzes.empty) await keys.commit();
      for (const a of assignments.docs) await deleteFileSafely(BUCKETS.private, a.data().attachment?.path);

      await d.recursiveDelete(course.ref); // removes content, quizzes, assignments, sessions, posts, replies
      await deleteFileSafely(BUCKETS.public, course.data.thumbnail?.path);
      if (course.data.status === 'accepted') await d.doc(`users/${course.data.instructorId}`).update({ 'stats.courses': FieldValue.increment(-1) }).catch(() => {});
      res.json({ deleted: true });
    });

  // ---- admin: approve / reject / disable -----------------------------------------------------------
  route(router, 'patch', '/admin/courses/:courseId/status', ['admin'],
    validate({ params: z.object({ courseId: id }), body: statusBody }), async (req, res) => {
      const { courseId } = req.valid.params;
      const { status, reason } = req.valid.body;
      const d = db();
      const result = await d.runTransaction(async (tx) => {
        const ref = d.doc(`courses/${courseId}`);
        const snap = await tx.get(ref);
        if (!snap.exists) throw notFound('Course');
        const c = snap.data();
        if (!canTransitionCourse(c.status, status)) throw new HttpError(409, 'invalid_transition', `A ${c.status} course cannot become ${status}.`);
        tx.update(ref, {
          status, rejectionReason: status === 'rejected' ? reason : null,
          reviewedBy: req.user.uid, reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          ...(status !== 'accepted' ? { featured: false } : {}),
        });
        const delta = status === 'accepted' ? 1 : c.status === 'accepted' ? -1 : 0;
        if (delta) tx.update(d.doc(`users/${c.instructorId}`), { 'stats.courses': FieldValue.increment(delta) });
        return { instructorId: c.instructorId, title: c.title, from: c.status };
      });
      const msg = { accepted: 'Your course is now live.', rejected: `Your course was rejected: ${reason}`, disabled: 'Your course was disabled by an administrator.' }[status];
      await notify([result.instructorId], { type: `course_${status}`, title: result.title, body: msg, link: '/instructor/courses' });
      res.json({ status });
    });

  route(router, 'patch', '/admin/courses/:courseId/featured', ['admin'],
    validate({ params: z.object({ courseId: id }), body: z.object({ featured: z.boolean() }).strict() }), async (req, res) => {
      const course = await getCourse(req.valid.params.courseId);
      if (course.data.status !== 'accepted') throw new HttpError(409, 'not_live', 'Only live courses can be featured.');
      await course.ref.update({ featured: req.valid.body.featured, updatedAt: FieldValue.serverTimestamp() });
      res.json({ featured: req.valid.body.featured });
    });
}

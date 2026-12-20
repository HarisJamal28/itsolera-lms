import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db } from '../lib/firebase.js';
import { signUpload, signDownload } from '../lib/storage.js';
import { PURPOSES, checkFile, newPath } from '../lib/uploadPolicy.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id } from '../schemas/common.js';
import { getOwnedCourse, isEnrolled } from '../services/access.js';
import { consumeUploadQuota } from '../services/quota.js';

const signBody = z.object({
  purpose: z.enum(Object.keys(PURPOSES)),
  contentType: z.string().max(100),
  size: z.number().int().positive(),
  courseId: id.optional(),
  assignmentId: id.optional(),
  invoiceId: id.optional(),
}).strict();

const downloadBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('submission'), submissionId: id }).strict(),
  z.object({ kind: z.literal('assignment-attachment'), courseId: id, assignmentId: id }).strict(),
  z.object({ kind: z.literal('invoice-proof'), invoiceId: id }).strict(),
]);

export function register(router) {
  // 1) Browser asks permission to upload one file; 2) backend decides path + limits; 3) browser uploads straight to Supabase.
  route(router, 'post', '/uploads/sign', 'any', limits.upload, validate({ body: signBody }), async (req, res) => {
    const b = req.valid.body;
    const { uid, role } = req.user;
    const policy = PURPOSES[b.purpose];
    if (!policy.roles.includes(role)) throw new HttpError(403, 'forbidden', 'You cannot upload this kind of file.');
    for (const need of policy.needs ?? []) {
      if (!b[need]) throw new HttpError(400, 'missing_context', `${need} is required for this upload.`);
    }
    const ctx = { courseId: b.courseId, assignmentId: b.assignmentId, invoiceId: b.invoiceId };

    if (b.purpose === 'assignment-attachment') await getOwnedCourse(b.courseId, req.user);

    if (b.purpose === 'submission') {
      if (!(await isEnrolled(uid, b.courseId))) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
      const a = await db().doc(`courses/${b.courseId}/assignments/${b.assignmentId}`).get();
      if (!a.exists || a.data().published !== true) throw notFound('Assignment');
      const { dueAt, allowLate, kind } = a.data();
      if (!allowLate && dueAt.toDate() < new Date()) throw new HttpError(409, 'deadline_passed', 'The deadline for this assignment has passed.');
      ctx.kind = kind;
    }

    if (b.purpose === 'invoice-proof') {
      const inv = await db().doc(`invoices/${b.invoiceId}`).get();
      if (!inv.exists || inv.data().userId !== uid) throw notFound('Invoice');
      if (inv.data().status !== 'pending') throw new HttpError(409, 'invoice_not_pending', 'This invoice is no longer awaiting payment.');
    }

    const check = checkFile(b.purpose, b.contentType, b.size, ctx);
    if (!check.ok) throw new HttpError(check.status, check.code, 'That file is not allowed.', { allowed: check.allowed, maxBytes: check.maxBytes });

    await consumeUploadQuota(uid);
    const path = newPath(b.purpose, ctx, uid, b.contentType);
    const signed = await signUpload(policy.bucket, path);
    res.json({ bucket: policy.bucket, path, token: signed.token, signedUrl: signed.signedUrl, contentType: b.contentType, maxBytes: check.maxBytes });
  });

  // Short-lived signed download link for a PRIVATE file, after an ownership/role check.
  route(router, 'post', '/files/url', 'any', limits.write, validate({ body: downloadBody }), async (req, res) => {
    const b = req.valid.body;
    const { uid, role } = req.user;
    let file = null;

    if (b.kind === 'submission') {
      const s = await db().doc(`submissions/${b.submissionId}`).get();
      if (!s.exists) throw notFound('Submission');
      const d = s.data();
      const allowed = role === 'admin' || d.userId === uid || (role === 'instructor' && d.instructorId === uid);
      if (!allowed) throw new HttpError(403, 'forbidden', 'You cannot open this file.');
      file = d.file;
    } else if (b.kind === 'assignment-attachment') {
      const a = await db().doc(`courses/${b.courseId}/assignments/${b.assignmentId}`).get();
      if (!a.exists) throw notFound('Assignment');
      const owner = role === 'instructor' && (await db().doc(`courses/${b.courseId}`).get()).data()?.instructorId === uid;
      const student = role === 'student' && a.data().published === true && (await isEnrolled(uid, b.courseId));
      if (!(role === 'admin' || owner || student)) throw new HttpError(403, 'forbidden', 'You cannot open this file.');
      file = a.data().attachment;
    } else {
      const inv = await db().doc(`invoices/${b.invoiceId}`).get();
      if (!inv.exists) throw notFound('Invoice');
      if (!(role === 'admin' || inv.data().userId === uid)) throw new HttpError(403, 'forbidden', 'You cannot open this file.');
      file = inv.data().proof;
    }

    if (!file?.path) throw new HttpError(404, 'no_file', 'No file is attached.');
    const url = await signDownload('private-docs', file.path, 60);
    res.json({ url, expiresIn: 60, name: file.name ?? null, contentType: file.contentType ?? null });
  });
}

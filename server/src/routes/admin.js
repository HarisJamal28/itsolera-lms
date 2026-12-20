import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { authAdmin, db, FieldValue } from '../lib/firebase.js';
import { randomPassword } from '../lib/ids.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { id, httpsUrl, storagePath, fileName } from '../schemas/common.js';
import { attachFile, deleteFileSafely } from '../services/files.js';
import { BUCKETS } from '../lib/uploadPolicy.js';

const inviteBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  displayName: z.string().trim().min(2).max(80),
  phone: z.string().trim().max(30).optional(),
  qualification: z.string().trim().max(200).optional(),
}).strict();

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(2).max(40);

const publicSettings = z.object({
  siteName: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500),
  contactEmail: z.string().trim().email().max(254).or(z.literal('')),
  contactPhone: z.string().trim().max(40),
  address: z.string().trim().max(300),
  copyright: z.string().trim().max(200),
  registrationMode: z.enum(['open', 'closed']),
  social: z.object({
    facebook: httpsUrl.or(z.literal('')), twitter: httpsUrl.or(z.literal('')), linkedin: httpsUrl.or(z.literal('')),
    instagram: httpsUrl.or(z.literal('')), youtube: httpsUrl.or(z.literal('')), whatsapp: httpsUrl.or(z.literal('')),
  }).partial().strict(),
}).partial().strict();

const paymentSettings = z.object({
  bankName: z.string().trim().max(100), accountTitle: z.string().trim().max(100), accountNumber: z.string().trim().max(60),
  branch: z.string().trim().max(100), instructions: z.string().trim().max(1000),
  invoiceDueDays: z.number().int().min(1).max(60),
  currency: z.string().regex(/^[A-Z]{3}$/),
  certificateSignatory: z.object({ name: z.string().trim().max(80), title: z.string().trim().max(80) }).partial().strict(),
}).partial().strict();

const nonEmpty = (o) => Object.keys(o).length > 0;

export function register(router) {
  // ---- instructor invite: admin creates the account; the instructor sets their own password --------
  route(router, 'post', '/admin/instructors', ['admin'], limits.write, validate({ body: inviteBody }), async (req, res) => {
    const { email, displayName, phone, qualification } = req.valid.body;
    const auth = authAdmin();
    let user;
    try {
      user = await auth.createUser({ email, displayName, password: randomPassword(), emailVerified: false });
    } catch (e) {
      if (e.code === 'auth/email-already-exists') throw new HttpError(409, 'email_in_use', 'An account with this email already exists.');
      throw e;
    }
    try {
      await auth.setCustomUserClaims(user.uid, { role: 'instructor' });
      await db().doc(`users/${user.uid}`).create({
        displayName, email, role: 'instructor', status: 'invited', phone: phone ?? '', whatsapp: '', city: '', address: '',
        qualification: qualification ?? '', bio: '', avatar: null, unreadCount: 0,
        stats: { courses: 0, enrollments: 0, ratingSum: 0, ratingCount: 0 },
        invitedBy: req.user.uid, claimsUpdatedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (e) {
      await auth.deleteUser(user.uid).catch(() => {});
      throw e;
    }
    // Sensitive: lets whoever holds it set the instructor's password. Returned to the admin only, never logged.
    const passwordResetLink = await auth.generatePasswordResetLink(email);
    res.status(201).json({ uid: user.uid, email, status: 'invited', passwordResetLink });
  });

  // Fresh reset link for an instructor who lost the first one.
  route(router, 'post', '/admin/users/:uid/reset-link', ['admin'], limits.write,
    validate({ params: z.object({ uid: id }), body: z.object({}).strict() }), async (req, res) => {
      const u = await authAdmin().getUser(req.valid.params.uid).catch(() => null);
      if (!u?.email) throw notFound('User');
      res.json({ passwordResetLink: await authAdmin().generatePasswordResetLink(u.email) });
    });

  route(router, 'patch', '/admin/users/:uid', ['admin'], limits.write,
    validate({ params: z.object({ uid: id }), body: z.object({ status: z.enum(['active', 'disabled']) }).strict() }), async (req, res) => {
      const { uid } = req.valid.params;
      if (uid === req.user.uid) throw new HttpError(400, 'cannot_modify_self', 'You cannot change your own account status.');
      const ref = db().doc(`users/${uid}`);
      if (!(await ref.get()).exists) throw notFound('User');
      const disabled = req.valid.body.status === 'disabled';
      await authAdmin().updateUser(uid, { disabled });
      if (disabled) await authAdmin().revokeRefreshTokens(uid);
      await ref.update({ status: req.valid.body.status, updatedAt: FieldValue.serverTimestamp() });
      res.json({ status: req.valid.body.status });
    });

  // "Delete" = soft delete: account disabled and hidden from lists; enrollments and invoices are kept for the records.
  route(router, 'delete', '/admin/users/:uid', ['admin'], validate({ params: z.object({ uid: id }) }), async (req, res) => {
    const { uid } = req.valid.params;
    if (uid === req.user.uid) throw new HttpError(400, 'cannot_modify_self', 'You cannot delete your own account.');
    const ref = db().doc(`users/${uid}`);
    const snap = await ref.get();
    if (!snap.exists) throw notFound('User');
    if (snap.data().role === 'admin') throw new HttpError(403, 'forbidden', 'Administrators cannot be deleted here.');
    if (snap.data().role === 'instructor') {
      const live = await db().collection('courses').where('instructorId', '==', uid).where('status', '==', 'accepted').limit(1).get();
      if (!live.empty) throw new HttpError(409, 'has_active_courses', 'This instructor has live courses. Disable those courses first.');
    }
    await authAdmin().updateUser(uid, { disabled: true });
    await authAdmin().revokeRefreshTokens(uid);
    await ref.update({ status: 'deleted', updatedAt: FieldValue.serverTimestamp() });
    res.json({ status: 'deleted' });
  });

  // Role change (student <-> instructor). Exercises the claims-refresh path: tokens are revoked and the
  // client is told through users/{uid}.claimsUpdatedAt. Admin role is only ever granted via scripts/create-admin.
  route(router, 'patch', '/admin/users/:uid/role', ['admin'], limits.write,
    validate({ params: z.object({ uid: id }), body: z.object({ role: z.enum(['student', 'instructor']) }).strict() }), async (req, res) => {
      const { uid } = req.valid.params;
      if (uid === req.user.uid) throw new HttpError(400, 'cannot_modify_self', 'You cannot change your own role.');
      const ref = db().doc(`users/${uid}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('User');
      if (snap.data().role === 'admin') throw new HttpError(403, 'forbidden', 'Administrator roles are not changed here.');
      await authAdmin().setCustomUserClaims(uid, { role: req.valid.body.role });
      await authAdmin().revokeRefreshTokens(uid);
      await ref.update({
        role: req.valid.body.role, claimsUpdatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        ...(req.valid.body.role === 'instructor' && !snap.data().stats ? { stats: { courses: 0, enrollments: 0, ratingSum: 0, ratingCount: 0 } } : {}),
      });
      res.json({ role: req.valid.body.role });
    });

  // ---- site settings --------------------------------------------------------------------------------
  route(router, 'put', '/admin/settings', ['admin'], limits.write,
    validate({ body: z.object({ public: publicSettings.optional(), payment: paymentSettings.optional() }).strict()
      .refine((o) => (o.public && nonEmpty(o.public)) || (o.payment && nonEmpty(o.payment)), 'Nothing to update') }), async (req, res) => {
      const d = db();
      const { public: pub, payment } = req.valid.body;
      const batch = d.batch();
      if (pub && nonEmpty(pub)) batch.set(d.doc('settings/public'), { ...pub, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      if (payment && nonEmpty(payment)) batch.set(d.doc('settings/payment'), { ...payment, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await batch.commit();
      res.json({ ok: true });
    });

  route(router, 'post', '/admin/settings/logo', ['admin'], limits.write,
    validate({ body: z.object({ path: storagePath, fileName: fileName.optional() }).strict() }), async (req, res) => {
      const ref = db().doc('settings/public');
      const old = (await ref.get()).data()?.logo?.path;
      const file = await attachFile({ purpose: 'site-logo', path: req.valid.body.path, uid: req.user.uid, fileName: req.valid.body.fileName });
      await ref.set({ logo: file, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      if (old && old !== file.path) await deleteFileSafely(BUCKETS.public, old);
      res.json({ logo: file });
    });

  // ---- categories ------------------------------------------------------------------------------------
  route(router, 'post', '/admin/categories', ['admin'], limits.write,
    validate({ body: z.object({ slug, name: z.string().trim().min(2).max(60), order: z.number().int().min(0).max(999).default(0) }).strict() }), async (req, res) => {
      const { slug: s, name, order } = req.valid.body;
      await db().doc(`categories/${s}`).create({ name, order, createdAt: FieldValue.serverTimestamp() });
      res.status(201).json({ slug: s });
    });

  route(router, 'patch', '/admin/categories/:slug', ['admin'], limits.write,
    validate({ params: z.object({ slug }), body: z.object({ name: z.string().trim().min(2).max(60).optional(), order: z.number().int().min(0).max(999).optional() }).strict()
      .refine(nonEmpty, 'Nothing to update') }), async (req, res) => {
      const ref = db().doc(`categories/${req.valid.params.slug}`);
      if (!(await ref.get()).exists) throw notFound('Category');
      await ref.update(req.valid.body);
      res.json({ ok: true });
    });

  route(router, 'delete', '/admin/categories/:slug', ['admin'], validate({ params: z.object({ slug }) }), async (req, res) => {
    const d = db();
    const used = (await d.collection('courses').where('categoryId', '==', req.valid.params.slug).count().get()).data().count;
    if (used > 0) throw new HttpError(409, 'category_in_use', `${used} course(s) use this category.`);
    await d.doc(`categories/${req.valid.params.slug}`).delete();
    res.json({ deleted: true });
  });
}

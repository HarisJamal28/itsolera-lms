import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { authAdmin, db, FieldValue } from '../lib/firebase.js';
import { serialize } from '../lib/serialize.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { emptyBody, id, fileName, storagePath } from '../schemas/common.js';
import { attachFile, deleteFileSafely } from '../services/files.js';
import { BUCKETS } from '../lib/uploadPolicy.js';

const profilePatch = z.object({
  displayName: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().max(30).optional(),
  whatsapp: z.string().trim().max(30).optional(),
  city: z.string().trim().max(80).optional(),
  address: z.string().trim().max(200).optional(),
  qualification: z.string().trim().max(200).optional(),
  bio: z.string().trim().max(1000).optional(),
}).strict().refine((o) => Object.keys(o).length > 0, 'Nothing to update');

/** Keep the names/avatars copied onto other docs in step with the profile (bounded, best effort). */
async function syncDenormalized(uid, role, { name, avatarUrl }) {
  const d = db();
  try {
    if (role === 'instructor') {
      const snap = await d.collection('courses').where('instructorId', '==', uid).limit(400).get();
      const batch = d.batch();
      snap.docs.forEach((s) => batch.update(s.ref, { ...(name !== undefined ? { instructorName: name } : {}), ...(avatarUrl !== undefined ? { instructorAvatar: avatarUrl } : {}) }));
      if (!snap.empty) await batch.commit();
    } else if (role === 'student' && name !== undefined) {
      const snap = await d.collection('enrollments').where('userId', '==', uid).limit(400).get();
      const batch = d.batch();
      snap.docs.forEach((s) => batch.update(s.ref, { studentName: name }));
      if (!snap.empty) await batch.commit();
    }
  } catch (e) { console.error('[me] denormalised sync failed:', e.message); }
}

export function register(router) {
  route(router, 'get', '/me', 'any', async (req, res) => {
    const snap = await db().doc(`users/${req.user.uid}`).get();
    if (!snap.exists) throw new HttpError(404, 'profile_missing', 'Your profile record is missing. Contact an administrator.');
    res.json({ uid: req.user.uid, role: req.user.role, profile: serialize(snap.data()) });
  });

  route(router, 'patch', '/me', 'any', limits.write, validate({ body: profilePatch }), async (req, res) => {
    const { uid, role } = req.user;
    const ref = db().doc(`users/${uid}`);
    const snap = await ref.get();
    if (!snap.exists) throw notFound('Profile');
    const patch = { ...req.valid.body, updatedAt: FieldValue.serverTimestamp() };
    if (snap.data().status === 'invited') patch.status = 'active'; // invited instructors become active when they complete their profile
    await ref.update(patch);
    if (patch.displayName) {
      await authAdmin().updateUser(uid, { displayName: patch.displayName }).catch((e) => console.error('[me] auth name:', e.message));
      await syncDenormalized(uid, role, { name: patch.displayName });
    }
    res.json({ ok: true });
  });

  route(router, 'post', '/me/avatar', 'any', limits.write,
    validate({ body: z.object({ path: storagePath, fileName: fileName.optional() }).strict() }), async (req, res) => {
      const { uid, role } = req.user;
      const ref = db().doc(`users/${uid}`);
      const user = (await ref.get()).data();
      const file = await attachFile({ purpose: 'avatar', path: req.valid.body.path, uid, fileName: req.valid.body.fileName });
      await ref.update({ avatar: file, updatedAt: FieldValue.serverTimestamp() });
      if (user?.avatar?.path && user.avatar.path !== file.path) await deleteFileSafely(BUCKETS.public, user.avatar.path);
      await syncDenormalized(uid, role, { avatarUrl: file.url });
      res.json({ avatar: file });
    });

  route(router, 'delete', '/me/avatar', 'any', async (req, res) => {
    const { uid, role } = req.user;
    const ref = db().doc(`users/${uid}`);
    const user = (await ref.get()).data();
    await ref.update({ avatar: null, updatedAt: FieldValue.serverTimestamp() });
    if (user?.avatar?.path) await deleteFileSafely(BUCKETS.public, user.avatar.path);
    await syncDenormalized(uid, role, { avatarUrl: null });
    res.json({ ok: true });
  });

  route(router, 'post', '/notifications/read', 'any',
    validate({ body: z.object({ ids: z.array(id).min(1).max(50) }).strict() }), async (req, res) => {
      const d = db();
      const { uid } = req.user;
      const refs = req.valid.body.ids.map((nid) => d.doc(`users/${uid}/notifications/${nid}`));
      const snaps = await d.getAll(...refs);
      const unread = snaps.filter((s) => s.exists && s.data().read === false);
      if (unread.length) {
        const batch = d.batch();
        unread.forEach((s) => batch.update(s.ref, { read: true }));
        batch.update(d.doc(`users/${uid}`), { unreadCount: FieldValue.increment(-unread.length) });
        await batch.commit();
      }
      res.json({ marked: unread.length });
    });

  route(router, 'post', '/notifications/read-all', 'any', validate({ body: emptyBody }), async (req, res) => {
    const d = db();
    const { uid } = req.user;
    const snap = await d.collection(`users/${uid}/notifications`).where('read', '==', false).limit(200).get();
    if (!snap.empty) {
      const batch = d.batch();
      snap.docs.forEach((s) => batch.update(s.ref, { read: true }));
      batch.update(d.doc(`users/${uid}`), { unreadCount: FieldValue.increment(-snap.size) });
      await batch.commit();
    }
    res.json({ marked: snap.size, more: snap.size === 200 });
  });
}

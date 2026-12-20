import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError } from '../lib/errors.js';
import { authAdmin, db, FieldValue } from '../lib/firebase.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';

const registerBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(2).max(80),
  phone: z.string().trim().max(30).optional(),
}).strict();

export function register(router) {
  // Students register through the backend so the role claim is set by the server, never by the user.
  route(router, 'post', '/auth/register', 'public', limits.register, validate({ body: registerBody }), async (req, res) => {
    const settings = await db().doc('settings/public').get();
    if (settings.exists && settings.data().registrationMode === 'closed') {
      throw new HttpError(403, 'registration_closed', 'Registration is currently closed.');
    }
    const { email, password, displayName, phone } = req.valid.body;
    const auth = authAdmin();
    let user;
    try {
      user = await auth.createUser({ email, password, displayName, emailVerified: false });
    } catch (e) {
      if (e.code === 'auth/email-already-exists') throw new HttpError(409, 'email_in_use', 'An account with this email already exists.');
      if (e.code === 'auth/invalid-password') throw new HttpError(400, 'weak_password', 'Password is too weak.');
      throw e;
    }
    try {
      await auth.setCustomUserClaims(user.uid, { role: 'student' });
      await db().doc(`users/${user.uid}`).create({
        displayName, email, role: 'student', status: 'active', phone: phone ?? '', whatsapp: '', city: '', address: '',
        qualification: '', bio: '', avatar: null, unreadCount: 0,
        claimsUpdatedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (e) {
      await auth.deleteUser(user.uid).catch(() => {}); // never leave a half-created account
      throw e;
    }
    res.status(201).json({ uid: user.uid, role: 'student' });
  });
}

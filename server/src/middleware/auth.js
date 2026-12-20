import { authAdmin } from '../lib/firebase.js';
import { HttpError } from '../lib/errors.js';

/**
 * Verifies the Firebase ID token (Bearer) and rejects revoked tokens and disabled accounts.
 * Sets req.user = { uid, email, role|null }. The role comes ONLY from the signed custom claim.
 */
export async function authenticate(req, _res, next) {
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '');
  if (!m) throw new HttpError(401, 'unauthenticated', 'Sign in to continue.');
  let decoded;
  try {
    decoded = await authAdmin().verifyIdToken(m[1], true);
  } catch (e) {
    const c = e?.code ?? '';
    if (c === 'auth/id-token-expired') throw new HttpError(401, 'token_expired', 'Your session expired. Please refresh.');
    if (c === 'auth/id-token-revoked') throw new HttpError(401, 'token_revoked', 'Your session was ended. Please sign in again.');
    if (c === 'auth/user-disabled') throw new HttpError(403, 'account_disabled', 'This account has been disabled.');
    throw new HttpError(401, 'invalid_token', 'Invalid sign-in token.');
  }
  req.user = { uid: decoded.uid, email: decoded.email ?? null, role: typeof decoded.role === 'string' ? decoded.role : null };
  next();
}

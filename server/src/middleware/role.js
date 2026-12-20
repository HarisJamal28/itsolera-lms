import { HttpError } from '../lib/errors.js';

export const requireRole = (roles) => (req, _res, next) => {
  // No role claim yet (just registered / claims changed): the client should refresh its token and retry.
  if (!req.user.role) throw new HttpError(403, 'claims_missing', 'Your account role is not in your token yet. Refresh your session and retry.');
  if (!roles.includes(req.user.role)) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
  next();
};

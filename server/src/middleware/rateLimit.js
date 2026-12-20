import { rateLimit } from 'express-rate-limit';

// Best-effort only: serverless instances do not share memory. A Vercel Firewall rate-limit rule is the
// real backstop (see README / PROGRESS), and uploads also have a per-user daily cap stored in Firestore.
const make = (windowMs, limit, code, message) => rateLimit({
  windowMs, limit,
  standardHeaders: 'draft-8', legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  handler: (_req, res) => res.status(429).json({ error: { code, message } }),
});

export const limits = {
  global:   make(15 * 60_000, 300, 'rate_limited', 'Too many requests. Please slow down.'),
  register: make(60 * 60_000, 10, 'rate_limited', 'Too many sign-up attempts. Try again later.'),
  upload:   make(15 * 60_000, 60, 'rate_limited', 'Too many upload requests. Try again later.'),
  write:    make(60_000, 60, 'rate_limited', 'Too many actions. Please slow down.'),
};

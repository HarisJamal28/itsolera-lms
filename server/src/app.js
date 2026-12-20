import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { registry } from './lib/define.js';
import { appEnv } from './config/env.js';
import { limits } from './middleware/rateLimit.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import * as health from './routes/health.js';
import * as auth from './routes/auth.js';
import * as me from './routes/me.js';
import * as uploads from './routes/uploads.js';
import * as courses from './routes/courses.js';
import * as invoices from './routes/invoices.js';
import * as learning from './routes/learning.js';
import * as assignments from './routes/assignments.js';
import * as community from './routes/community.js';
import * as certificates from './routes/certificates.js';
import * as reviews from './routes/reviews.js';
import * as admin from './routes/admin.js';

export function createApp() {
  registry.length = 0; // rebuild the route table (used by tests/security.test.js)
  const app = express();
  app.set('trust proxy', 1);            // Vercel sits in front: needed for correct client IPs
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  // CORS: only the GitHub Pages origin(s) and local dev listed in ALLOWED_ORIGINS. Other origins get no CORS headers.
  app.use(cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // non-browser clients (curl, scripts): still need a valid token
      try { cb(null, appEnv().origins.includes(origin)); } catch (e) { cb(e); }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['Content-Disposition'],
    maxAge: 600,
  }));
  app.use(limits.global);
  app.use(express.json({ limit: '200kb' }));

  const api = express.Router();
  for (const mod of [health, auth, me, uploads, courses, invoices, learning, assignments, community, certificates, reviews, admin]) {
    mod.register(api);
  }
  app.use('/api', api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

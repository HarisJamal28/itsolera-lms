import { z } from 'zod';

export class EnvError extends Error {
  constructor(message) { super(message); this.name = 'EnvError'; }
}

/** Accepts the key pasted as one line with literal \n, optionally wrapped in quotes. */
export function normalizePrivateKey(raw = '') {
  let k = String(raw).trim();
  if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) k = k.slice(1, -1);
  return k.replace(/\\n/g, '\n');
}

function parse(schema, label) {
  const r = schema.safeParse(process.env);
  if (!r.success) {
    throw new EnvError(`Missing or invalid ${label} environment variables: ${r.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  return r.data;
}

const firebaseSchema = z.object({
  FIREBASE_PROJECT_ID: z.string().min(1),
  FIREBASE_CLIENT_EMAIL: z.string().email(),
  FIREBASE_PRIVATE_KEY: z.string().min(100),
});
const supabaseSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: z.string().min(20),
});
const appSchema = z.object({
  ALLOWED_ORIGINS: z.string().min(1),
  PUBLIC_SITE_URL: z.string().url().default('http://localhost:5173'),
});

export function firebaseEnv() {
  const e = parse(firebaseSchema, 'Firebase');
  return { projectId: e.FIREBASE_PROJECT_ID, clientEmail: e.FIREBASE_CLIENT_EMAIL, privateKey: normalizePrivateKey(e.FIREBASE_PRIVATE_KEY) };
}
export function supabaseEnv() {
  const e = parse(supabaseSchema, 'Supabase');
  return { url: e.SUPABASE_URL.replace(/\/$/, ''), secretKey: e.SUPABASE_SECRET_KEY };
}
export function appEnv() {
  const e = parse(appSchema, 'app');
  let origins;
  try {
    origins = e.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean).map((o) => new URL(o).origin);
  } catch {
    throw new EnvError('ALLOWED_ORIGINS must be a comma-separated list of origins like https://user.github.io');
  }
  return { origins, publicSiteUrl: e.PUBLIC_SITE_URL.replace(/\/$/, '') };
}

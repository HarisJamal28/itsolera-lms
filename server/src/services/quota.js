import { db, Timestamp } from '../lib/firebase.js';
import { HttpError } from '../lib/errors.js';

export const DAILY_UPLOAD_LIMIT = 40;

/** Per-user daily cap on signed upload URLs. Survives serverless restarts because it lives in Firestore. */
export async function consumeUploadQuota(uid, limit = DAILY_UPLOAD_LIMIT) {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const ref = db().doc(`uploadQuotas/${uid}_${day}`);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const n = snap.data()?.n ?? 0;
    if (n >= limit) throw new HttpError(429, 'upload_quota', 'Daily upload limit reached. Please try again tomorrow.');
    // expiresAt lets you add a Firestore TTL policy later to auto-clean these tiny docs.
    tx.set(ref, { uid, day, n: n + 1, expiresAt: Timestamp.fromMillis(Date.now() + 3 * 86_400_000) }, { merge: true });
  });
}

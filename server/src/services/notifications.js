import { db, FieldValue } from '../lib/firebase.js';

/** Best-effort in-app notifications. Never throws: a notification must not break the action that caused it. */
export async function notify(uids, { type, title, body = '', link = '' }) {
  try {
    const unique = [...new Set(uids.filter(Boolean))].slice(0, 200);
    if (!unique.length) return;
    const d = db();
    const batch = d.batch();
    for (const uid of unique) {
      batch.set(d.collection(`users/${uid}/notifications`).doc(), { type, title, body, link, read: false, createdAt: FieldValue.serverTimestamp() });
      batch.set(d.doc(`users/${uid}`), { unreadCount: FieldValue.increment(1) }, { merge: true });
    }
    await batch.commit();
  } catch (e) { console.error('[notify] failed:', e.message); }
}

export async function notifyAdmins(payload) {
  try {
    const snap = await db().collection('users').where('role', '==', 'admin').limit(20).get();
    await notify(snap.docs.map((s) => s.id), payload);
  } catch (e) { console.error('[notifyAdmins] failed:', e.message); }
}

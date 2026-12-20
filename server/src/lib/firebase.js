import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp, AggregateField } from 'firebase-admin/firestore';
import { firebaseEnv } from '../config/env.js';

let authOverride = null;
export const __setAuthForTests = (fake) => { authOverride = fake; };

let settingsApplied = false;
function init() {
  const existing = getApps()[0];
  if (existing) return existing;
  const { projectId, clientEmail, privateKey } = firebaseEnv();
  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }), projectId });
}

export const authAdmin = () => authOverride ?? getAuth(init());

export function db() {
  const d = getFirestore(init());
  if (!settingsApplied) {
    try { d.settings({ ignoreUndefinedProperties: true }); } catch { /* already initialised */ }
    settingsApplied = true;
  }
  return d;
}
export { FieldValue, Timestamp, AggregateField };

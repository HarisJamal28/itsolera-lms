import { createClient } from '@supabase/supabase-js';
import { supabaseEnv } from '../config/env.js';
import { HttpError } from './errors.js';
import { BUCKETS } from './uploadPolicy.js';

export { BUCKETS };
const TIMEOUT_MS = 8000;
let client;

function sb() {
  if (!client) {
    const { url, secretKey } = supabaseEnv();
    client = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      // A slow or paused Supabase must never hang a serverless function.
      global: { fetch: (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(TIMEOUT_MS) }) },
    });
  }
  return client;
}

const unavailable = (cause) => {
  console.error('[storage] unavailable:', cause?.message ?? cause);
  return new HttpError(503, 'storage_unavailable', 'File storage is temporarily unavailable. Please try again later.');
};
const isNotFound = (e) => e && (String(e.statusCode) === '404' || /not.?found/i.test(e.message ?? ''));

export async function signUpload(bucket, path) {
  try {
    const { data, error } = await sb().storage.from(bucket).createSignedUploadUrl(path, { upsert: false });
    if (error) throw error;
    return data; // { signedUrl, token, path }
  } catch (e) { throw unavailable(e); }
}

export async function signDownload(bucket, path, seconds = 60) {
  try {
    const { data, error } = await sb().storage.from(bucket).createSignedUrl(path, seconds);
    if (error) throw error;
    return data.signedUrl;
  } catch (e) { throw unavailable(e); }
}

/** { size, contentType } or null when the object does not exist. Throws 503 on infrastructure failure. */
export async function statObject(bucket, path) {
  try {
    const { data, error } = await sb().storage.from(bucket).info(path);
    if (error) { if (isNotFound(error)) return null; throw error; }
    return { size: data.size ?? 0, contentType: data.contentType ?? null };
  } catch (e) {
    if (isNotFound(e)) return null;
    throw unavailable(e);
  }
}

export function publicUrl(path) {
  return sb().storage.from(BUCKETS.public).getPublicUrl(path).data.publicUrl;
}

export async function removeObject(bucket, path) {
  const { error } = await sb().storage.from(bucket).remove([path]);
  if (error) throw error;
}

export { sb as supabaseClient };

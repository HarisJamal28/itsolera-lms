import { db, FieldValue } from '../lib/firebase.js';
import { HttpError } from '../lib/errors.js';
import { BUCKETS, PURPOSES, checkFile, pathBelongs } from '../lib/uploadPolicy.js';
import { statObject, publicUrl, removeObject } from '../lib/storage.js';

/**
 * Validate a path the browser says it uploaded, and build the file record to store in Firestore.
 * Size and type come from Supabase itself, never from the browser. Throws 503 if storage is down.
 */
export async function attachFile({ purpose, path, uid, ctx = {}, fileName }) {
  if (!pathBelongs(purpose, path, ctx, uid)) throw new HttpError(400, 'invalid_file_path', 'That file path is not valid for this action.');
  const bucket = PURPOSES[purpose].bucket;
  const stat = await statObject(bucket, path);
  if (!stat) throw new HttpError(400, 'file_not_uploaded', 'The file was not found. Upload it first, then try again.');
  const check = checkFile(purpose, stat.contentType, stat.size, ctx);
  if (!check.ok) {
    await deleteFileSafely(bucket, path);
    throw new HttpError(check.status, check.code, 'The uploaded file is not allowed.', { maxBytes: check.maxBytes });
  }
  return {
    path,
    ...(bucket === BUCKETS.public ? { url: publicUrl(path) } : {}),
    contentType: stat.contentType,
    size: stat.size,
    name: fileName ?? path.split('/').pop(),
  };
}

/** Non-fatal variant: a storage outage returns { file: null, warning } so the record can still be saved. */
export async function tryAttachFile(args) {
  try {
    return { file: await attachFile(args), warning: null };
  } catch (e) {
    if (e instanceof HttpError && e.status === 503) return { file: null, warning: 'file_unavailable' };
    throw e;
  }
}

/** Delete an object; if Supabase is unreachable, queue it for later so nothing is orphaned silently. */
export async function deleteFileSafely(bucket, path) {
  if (!path) return;
  try {
    await removeObject(bucket, path);
  } catch (e) {
    console.error('[files] delete failed, queued:', path, e.message);
    try { await db().collection('fileCleanup').add({ bucket, path, attempts: 1, error: String(e.message).slice(0, 200), createdAt: FieldValue.serverTimestamp() }); }
    catch (e2) { console.error('[files] could not queue cleanup:', e2.message); }
  }
}

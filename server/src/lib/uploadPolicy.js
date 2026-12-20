import { randomUUID } from 'node:crypto';

const KB = 1024, MB = 1024 * KB;
const IMG = ['image/jpeg', 'image/png', 'image/webp'];
const DOC = ['application/pdf', ...IMG];
const ZIP = ['application/zip', 'application/x-zip-compressed'];

export const BUCKETS = { public: 'public-media', private: 'private-docs' };

/** One row per thing a browser may upload. Anything not listed cannot be signed. */
export const PURPOSES = {
  avatar:                  { bucket: BUCKETS.public,  roles: ['student', 'instructor', 'admin'], types: IMG, maxBytes: 200 * KB },
  'course-thumbnail':      { bucket: BUCKETS.public,  roles: ['instructor'], types: IMG, maxBytes: 400 * KB },
  'site-logo':             { bucket: BUCKETS.public,  roles: ['admin'], types: IMG, maxBytes: 300 * KB },
  'assignment-attachment': { bucket: BUCKETS.private, roles: ['instructor'], types: DOC, maxBytes: 5 * MB, needs: ['courseId'] },
  submission:              { bucket: BUCKETS.private, roles: ['student'], types: DOC, maxBytes: 5 * MB, needs: ['courseId', 'assignmentId'] },
  'invoice-proof':         { bucket: BUCKETS.private, roles: ['student'], types: DOC, maxBytes: 3 * MB, needs: ['invoiceId'] },
};

export const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
};

/** Project submissions may also be a zip, up to 10 MB. */
export function limitsFor(purpose, ctx = {}) {
  const p = PURPOSES[purpose];
  if (purpose === 'submission' && ctx.kind === 'project') return { types: [...DOC, ...ZIP], maxBytes: 10 * MB };
  return { types: p.types, maxBytes: p.maxBytes };
}

export function checkFile(purpose, contentType, size, ctx = {}) {
  const l = limitsFor(purpose, ctx);
  if (!l.types.includes(contentType)) return { ok: false, status: 400, code: 'file_type_not_allowed', allowed: l.types };
  if (!Number.isFinite(size) || size <= 0) return { ok: false, status: 400, code: 'file_empty' };
  if (size > l.maxBytes) return { ok: false, status: 413, code: 'file_too_large', maxBytes: l.maxBytes };
  return { ok: true, maxBytes: l.maxBytes };
}

/** The backend, not the browser, decides where files go. */
export function pathPrefix(purpose, ctx, uid) {
  switch (purpose) {
    case 'avatar': return `avatars/${uid}/`;
    case 'course-thumbnail': return `thumbnails/${uid}/`;
    case 'site-logo': return 'site/';
    case 'assignment-attachment': return `assignment-attachments/${ctx.courseId}/`;
    case 'submission': return `submissions/${ctx.courseId}/${ctx.assignmentId}/${uid}/`;
    case 'invoice-proof': return `invoice-proofs/${uid}/${ctx.invoiceId}/`;
    default: throw new Error(`Unknown purpose ${purpose}`);
  }
}
export const newPath = (purpose, ctx, uid, contentType) =>
  `${pathPrefix(purpose, ctx, uid)}${randomUUID()}.${EXT[contentType]}`;

/** True only if `path` sits under the prefix this user is allowed to use for this purpose. */
export function pathBelongs(purpose, path, ctx, uid) {
  return typeof path === 'string'
    && path.length <= 300
    && /^[a-zA-Z0-9/_.\-]+$/.test(path)
    && !path.includes('..')
    && path.startsWith(pathPrefix(purpose, ctx, uid));
}

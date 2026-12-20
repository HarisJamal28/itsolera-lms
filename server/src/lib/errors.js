export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, 'not_found', `${what} not found`);
export function httpAssert(cond, status, code, message, details) {
  if (!cond) throw new HttpError(status, code, message, details);
}
/** Runs a handler and forwards both sync throws and rejected promises to next(). */
export const asyncHandler = (fn) => (req, res, next) => {
  try { Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { next(e); }
};

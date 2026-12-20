import { HttpError } from '../lib/errors.js';
import { EnvError } from '../config/env.js';

export const notFoundHandler = (_req, res) =>
  res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });

export function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON.' } });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large.' } });
  if (err instanceof EnvError) {
    console.error('[config]', err.message);
    return res.status(500).json({ error: { code: 'server_misconfigured', message: 'The server is not configured correctly.' } });
  }
  if (err?.code === 6) return res.status(409).json({ error: { code: 'already_exists', message: 'This record already exists.' } }); // Firestore ALREADY_EXISTS
  console.error('[unhandled]', err);
  return res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong on our side.' } });
}

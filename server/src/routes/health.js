import { route } from '../lib/define.js';

export function register(router) {
  // Touches no database on purpose: it proves the function is up, nothing more.
  route(router, 'get', '/health', 'public', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));
}

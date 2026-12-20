import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/role.js';
import { asyncHandler } from './errors.js';

export const ROLES = ['student', 'instructor', 'admin'];
/** Every route is recorded here with its access rule. tests/security.test.js walks this list. */
export const registry = [];

/**
 * route(router, method, path, access, ...handlers)
 *   access: 'public' | 'any' (any signed-in role) | ['admin'] | ['instructor','admin'] ...
 * There is no way to register a route without declaring its access, and non-public routes always
 * get token verification + the role check BEFORE any other handler.
 */
export function route(router, method, path, access, ...handlers) {
  const m = method.toLowerCase();
  const valid = access === 'public' || access === 'any' || (Array.isArray(access) && access.length && access.every((r) => ROLES.includes(r)));
  if (!valid) throw new Error(`Invalid access rule for ${method} ${path}`);
  const gate = access === 'public' ? [] : [asyncHandler(authenticate), requireRole(access === 'any' ? ROLES : access)];
  registry.push({ method: m.toUpperCase(), path: `/api${path}`, access });
  router[m](path, ...gate, ...handlers.flat().map((h) => asyncHandler(h)));
}

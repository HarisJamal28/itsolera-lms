// The security net: walks EVERY registered route and checks its access rule is enforced.
// This is the test the old app would have failed (unprotected admin/instructor/payment routes).
process.env.NODE_ENV = 'test';
process.env.FIREBASE_PROJECT_ID = 'demo-itsolera';
process.env.FIREBASE_CLIENT_EMAIL = 'test@demo-itsolera.iam.gserviceaccount.com';
process.env.FIREBASE_PRIVATE_KEY = 'x'.repeat(120);
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_' + 'x'.repeat(30);
process.env.ALLOWED_ORIGINS = 'http://localhost:5173,https://harisjamal28.github.io';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { registry, ROLES } from '../src/lib/define.js';
import { __setAuthForTests } from '../src/lib/firebase.js';

const TOKENS = {
  'tok-student': { uid: 'u-student', role: 'student' },
  'tok-instructor': { uid: 'u-instructor', role: 'instructor' },
  'tok-admin': { uid: 'u-admin', role: 'admin' },
  'tok-norole': { uid: 'u-ghost' },
};
const ERR = { 'tok-expired': 'auth/id-token-expired', 'tok-revoked': 'auth/id-token-revoked', 'tok-disabled': 'auth/user-disabled' };

let server, base, routes;
before(async () => {
  __setAuthForTests({
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true, 'tokens must always be checked for revocation');
      if (TOKENS[token]) return TOKENS[token];
      const e = new Error('x'); e.code = ERR[token] ?? 'auth/argument-error'; throw e;
    },
  });
  const app = createApp();
  routes = [...registry];
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); __setAuthForTests(null); });

const call = (method, path, { token, body, headers = {} } = {}) => fetch(base + path, {
  method, signal: AbortSignal.timeout(5000),
  headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});
const fill = (p) => p.replace(/:[A-Za-z]+/g, 'x1');
const roleToken = (r) => `tok-${r}`;

test('route table is not empty and public routes are exactly the pinned allow-list', () => {
  assert.ok(routes.length >= 55, `expected 55+ routes, got ${routes.length}`);
  const pub = routes.filter((r) => r.access === 'public').map((r) => `${r.method} ${r.path}`).sort();
  assert.deepEqual(pub, ['GET /api/health', 'POST /api/auth/register']);
});

test('every route declares a valid access rule', () => {
  for (const r of routes) {
    const ok = r.access === 'public' || r.access === 'any' || (Array.isArray(r.access) && r.access.length > 0 && r.access.every((x) => ROLES.includes(x)));
    assert.ok(ok, `${r.method} ${r.path} has invalid access`);
  }
});

test('every protected route: no token -> 401, garbage token -> 401', async () => {
  for (const r of routes.filter((x) => x.access !== 'public')) {
    const a = await call(r.method, fill(r.path));
    assert.equal(a.status, 401, `${r.method} ${r.path} without token returned ${a.status}`);
    const b = await call(r.method, fill(r.path), { token: 'tok-garbage' });
    assert.equal(b.status, 401, `${r.method} ${r.path} with garbage token returned ${b.status}`);
  }
});

test('every protected route: signed-in user with NO role claim -> 403 claims_missing', async () => {
  for (const r of routes.filter((x) => x.access !== 'public')) {
    const res = await call(r.method, fill(r.path), { token: 'tok-norole' });
    assert.equal(res.status, 403, `${r.method} ${r.path}`);
    assert.equal((await res.json()).error.code, 'claims_missing');
  }
});

test('every protected route rejects each role that is not allowed (403 forbidden)', async () => {
  let checked = 0;
  for (const r of routes.filter((x) => Array.isArray(x.access))) {
    for (const role of ROLES.filter((x) => !r.access.includes(x))) {
      const res = await call(r.method, fill(r.path), { token: roleToken(role) });
      assert.equal(res.status, 403, `${r.method} ${r.path} as ${role} returned ${res.status}`);
      assert.equal((await res.json()).error.code, 'forbidden');
      checked += 1;
    }
  }
  assert.ok(checked >= 80, `only ${checked} role denials were checked`);
});

test('admin-only routes are closed to students and instructors', async () => {
  const adminOnly = routes.filter((r) => Array.isArray(r.access) && r.access.length === 1 && r.access[0] === 'admin');
  assert.ok(adminOnly.length >= 15);
  for (const r of adminOnly) for (const role of ['student', 'instructor']) {
    assert.equal((await call(r.method, fill(r.path), { token: roleToken(role) })).status, 403, `${r.method} ${r.path} as ${role}`);
  }
});

test('allowed roles pass the auth gate (body routes reach validation, which rejects junk with 400)', async () => {
  let checked = 0;
  for (const r of routes.filter((x) => x.access !== 'public' && ['POST', 'PUT', 'PATCH'].includes(x.method))) {
    const roles = r.access === 'any' ? ROLES : r.access;
    for (const role of roles) {
      const res = await call(r.method, fill(r.path), { token: roleToken(role), body: { __bogus: 1 } });
      assert.equal(res.status, 400, `${r.method} ${r.path} as ${role} returned ${res.status}`);
      assert.equal((await res.json()).error.code, 'validation_error');
      checked += 1;
    }
  }
  assert.ok(checked > 60, `only ${checked} allowed-role checks ran`);
});

test('revoked / expired / disabled tokens are rejected with specific codes', async () => {
  const cases = [['tok-revoked', 401, 'token_revoked'], ['tok-expired', 401, 'token_expired'], ['tok-disabled', 403, 'account_disabled']];
  for (const [token, status, code] of cases) {
    const res = await call('GET', '/api/me', { token });
    assert.equal(res.status, status);
    assert.equal((await res.json()).error.code, code);
  }
});

test('health works without a token and touches no database', async () => {
  const res = await call('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'ok');
});

test('register validates input (public route, still strict)', async () => {
  const res = await call('POST', '/api/auth/register', { body: { email: 'nope', password: '1', displayName: 'x', role: 'admin' } });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'validation_error');
});

test('a user cannot smuggle a role into registration or profile updates', async () => {
  const a = await call('POST', '/api/auth/register', { body: { email: 'a@b.co', password: 'longenough1', displayName: 'Abc', role: 'admin' } });
  assert.equal(a.status, 400);
  const b = await call('PATCH', '/api/me', { token: 'tok-student', body: { role: 'admin' } });
  assert.equal(b.status, 400);
});

test('CORS: allowed origins get headers, others do not; preflight works', async () => {
  const ok = await call('GET', '/api/health', { headers: { origin: 'https://harisjamal28.github.io' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://harisjamal28.github.io');
  const local = await call('GET', '/api/health', { headers: { origin: 'http://localhost:5173' } });
  assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const bad = await call('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  const pre = await call('OPTIONS', '/api/courses', { headers: { origin: 'https://harisjamal28.github.io', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
  assert.ok(pre.status === 204 || pre.status === 200);
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /authorization/i);
});

test('security headers, no-store, JSON 404 and bad-JSON handling', async () => {
  const res = await call('GET', '/api/health');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-powered-by'), null);
  const nf = await call('GET', '/api/does-not-exist');
  assert.equal(nf.status, 404);
  assert.equal((await nf.json()).error.code, 'not_found');
  const bad = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, 'invalid_json');
});

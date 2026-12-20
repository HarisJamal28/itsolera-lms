// Regenerates docs/api-routes.md from the live route registry:  npm run docs:routes
process.env.NODE_ENV = 'test';
const { createApp } = await import('../src/app.js');
const { registry } = await import('../src/lib/define.js');
const { writeFileSync } = await import('node:fs');
createApp();
const acc = (a) => (a === 'public' ? 'public' : a === 'any' ? 'any signed-in role' : a.join(', '));
const rows = registry.map((r) => `| ${r.method} | \`${r.path}\` | ${acc(r.access)} |`);
writeFileSync(new URL('../../docs/api-routes.md', import.meta.url), [
  '# API routes (generated from the live route registry)', '',
  'Every request needs `Authorization: Bearer <Firebase ID token>` unless the access column says **public**.',
  'Errors are always `{ "error": { "code", "message", "details?" } }`. Regenerate with `npm run docs:routes` (in server/).', '',
  '| Method | Path | Who may call |', '|---|---|---|', ...rows, ''].join('\n'));
console.log(`${registry.length} routes written to docs/api-routes.md`);

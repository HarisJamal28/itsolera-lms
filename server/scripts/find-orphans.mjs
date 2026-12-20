// Finds Supabase files that no Firestore record points to ("orphans") and records that point to missing files.
// Also drains the fileCleanup queue (failed deletes). It scans whole collections: run it rarely (free-tier reads!).
//   npm run orphans                 -> report only
//   npm run orphans -- --delete     -> also delete orphans older than 24h and retry queued deletes
import { db } from '../src/lib/firebase.js';
import { supabaseClient, BUCKETS } from '../src/lib/storage.js';

const DELETE = process.argv.includes('--delete');
const GRACE_MS = 24 * 3600_000; // never delete a file that was probably uploaded a moment ago
const d = db();
const sb = supabaseClient();

async function listAll(bucket, prefix = '') {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 100, offset });
    if (error) throw error;
    for (const item of data) {
      const p = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) out.push(...(await listAll(bucket, p))); // folder
      else out.push({ path: p, createdAt: new Date(item.created_at ?? 0).getTime(), size: item.metadata?.size ?? 0 });
    }
    if (data.length < 100) break;
  }
  return out;
}

const refs = { [BUCKETS.public]: new Set(), [BUCKETS.private]: new Set() };
const add = (bucket, f) => f?.path && refs[bucket].add(f.path);
const scan = async (label, query, fn) => { const s = await query.get(); s.docs.forEach(fn); console.log(`scanned ${s.size} ${label}`); };

await scan('users', d.collection('users'), (s) => add(BUCKETS.public, s.data().avatar));
await scan('courses', d.collection('courses'), (s) => add(BUCKETS.public, s.data().thumbnail));
await scan('assignments', d.collectionGroup('assignments'), (s) => add(BUCKETS.private, s.data().attachment));
await scan('submissions', d.collection('submissions'), (s) => add(BUCKETS.private, s.data().file));
await scan('invoices', d.collection('invoices'), (s) => add(BUCKETS.private, s.data().proof));
add(BUCKETS.public, (await d.doc('settings/public').get()).data()?.logo);

let orphans = 0, dangling = 0;
for (const bucket of Object.values(BUCKETS)) {
  const files = await listAll(bucket);
  const present = new Set(files.map((f) => f.path));
  const old = files.filter((f) => !refs[bucket].has(f.path));
  console.log(`\n[${bucket}] ${files.length} files, ${old.length} unreferenced`);
  for (const f of old) {
    const aged = Date.now() - f.createdAt > GRACE_MS;
    console.log(`  orphan: ${f.path} (${f.size} B)${aged ? '' : '  [younger than 24h, kept]'}`);
    orphans++;
    if (DELETE && aged) { const { error } = await sb.storage.from(bucket).remove([f.path]); console.log(error ? `    delete failed: ${error.message}` : '    deleted'); }
  }
  for (const p of refs[bucket]) if (!present.has(p)) { console.log(`  DANGLING record -> missing file: ${p}`); dangling++; }
}

const queue = await d.collection('fileCleanup').limit(200).get();
console.log(`\nfileCleanup queue: ${queue.size} item(s)`);
if (DELETE) for (const q of queue.docs) {
  const { bucket, path } = q.data();
  const { error } = await sb.storage.from(bucket).remove([path]);
  if (!error) { await q.ref.delete(); console.log(`  cleared ${path}`); } else { await q.ref.update({ attempts: (q.data().attempts ?? 0) + 1 }); console.log(`  still failing ${path}: ${error.message}`); }
}
console.log(`\nDone: ${orphans} orphan file(s), ${dangling} dangling record(s).${DELETE ? '' : ' Re-run with --delete to clean up.'}`);

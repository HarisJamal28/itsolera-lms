// End-to-end acceptance test against a RUNNING API (local or deployed) and your real Firebase project.
// It walks the whole product: register -> invite instructor -> course -> approve -> invoice -> paid -> learn ->
// quiz -> assignment -> grade -> certificate -> review -> community -> sessions -> uploads -> security checks.
//
//   API_BASE_URL=https://your-api.vercel.app ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run smoke
//
// It creates clearly-named test accounts and one test course, then disables them at the end.
import { randomBytes } from 'node:crypto';

const BASE = (process.env.API_BASE_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const KEY = process.env.FIREBASE_WEB_API_KEY;
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!KEY || !ADMIN_EMAIL || !ADMIN_PASSWORD) { console.error('Set FIREBASE_WEB_API_KEY, ADMIN_EMAIL and ADMIN_PASSWORD (in server/.env or the shell).'); process.exit(1); }

const run = randomBytes(3).toString('hex');
const studentEmail = `smoke-student-${run}@example.com`;
const instructorEmail = `smoke-instructor-${run}@example.com`;
const PASSWORD = `Smoke-${randomBytes(6).toString('hex')}`;
const ctx = {};
let passed = 0, failed = 0;

async function api(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(30000),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = r.headers.get('content-type') ?? '';
  return { status: r.status, json: ct.includes('json') ? await r.json() : null, res: r };
}
async function identity(endpoint, payload) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json(); if (!r.ok) throw new Error(`${endpoint}: ${j.error?.message}`); return j;
}
const signIn = async (email, password) => (await identity('accounts:signInWithPassword', { email, password, returnSecureToken: true })).idToken;
const expect = (r, status, code) => {
  if (r.status !== status || (code && r.json?.error?.code !== code)) throw new Error(`expected ${status}${code ? ' ' + code : ''}, got ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`);
  return r.json;
};
async function step(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}
const future = (days) => new Date(Date.now() + days * 86_400_000).toISOString();

console.log(`\nITSolera smoke test -> ${BASE}\n`);

console.log('Basics & security');
await step('health responds', async () => expect(await api('GET', '/api/health'), 200));
await step('no token -> 401', async () => expect(await api('GET', '/api/me'), 401, 'unauthenticated'));
await step('register student', async () => {
  const j = expect(await api('POST', '/api/auth/register', { body: { email: studentEmail, password: PASSWORD, displayName: 'Smoke Student' } }), 201);
  ctx.studentUid = j.uid; ctx.student = await signIn(studentEmail, PASSWORD);
});
await step('register with a role field is rejected', async () => expect(await api('POST', '/api/auth/register', { body: { email: `x${studentEmail}`, password: PASSWORD, displayName: 'Hacker', role: 'admin' } }), 400, 'validation_error'));
await step('duplicate email -> 409', async () => expect(await api('POST', '/api/auth/register', { body: { email: studentEmail, password: PASSWORD, displayName: 'Dup' } }), 409, 'email_in_use'));
await step('GET /me returns role student from the token claim', async () => { const j = expect(await api('GET', '/api/me', { token: ctx.student }), 200); if (j.role !== 'student') throw new Error('role ' + j.role); });
await step('student cannot call admin routes', async () => expect(await api('GET', '/api/admin/earnings', { token: ctx.student }), 403, 'forbidden'));
await step('student cannot write a role through PATCH /me', async () => expect(await api('PATCH', '/api/me', { token: ctx.student, body: { role: 'admin' } }), 400));
await step('student can update own profile', async () => expect(await api('PATCH', '/api/me', { token: ctx.student, body: { city: 'Wah Cantt', phone: '03001234567' } }), 200));

console.log('\nAdmin & instructor onboarding');
await step('admin signs in (needs create-admin)', async () => { ctx.admin = await signIn(ADMIN_EMAIL, ADMIN_PASSWORD); const j = expect(await api('GET', '/api/me', { token: ctx.admin }), 200); if (j.role !== 'admin') throw new Error('not an admin: ' + j.role); });
await step('admin earnings aggregation works (indexes OK)', async () => { const j = expect(await api('GET', '/api/admin/earnings', { token: ctx.admin }), 200); if (typeof j.lifetime?.total !== 'number') throw new Error('bad shape'); });
await step('admin invoice list works', async () => expect(await api('GET', '/api/admin/invoices?status=paid&limit=5', { token: ctx.admin }), 200));
await step('admin invites an instructor (no temp password handed out)', async () => {
  const j = expect(await api('POST', '/api/admin/instructors', { token: ctx.admin, body: { email: instructorEmail, displayName: 'Smoke Instructor', qualification: 'MSc CS' } }), 201);
  if (!j.passwordResetLink) throw new Error('no reset link'); ctx.instructorUid = j.uid; ctx.resetLink = j.passwordResetLink;
});
await step('instructor sets their own password via the reset link and signs in', async () => {
  const oobCode = new URL(ctx.resetLink).searchParams.get('oobCode');
  await identity('accounts:resetPassword', { oobCode, newPassword: PASSWORD });
  ctx.instructor = await signIn(instructorEmail, PASSWORD);
  const j = expect(await api('GET', '/api/me', { token: ctx.instructor }), 200);
  if (j.role !== 'instructor' || j.profile.status !== 'invited') throw new Error(JSON.stringify(j));
});
await step('instructor completes profile -> status becomes active', async () => {
  expect(await api('PATCH', '/api/me', { token: ctx.instructor, body: { bio: 'Smoke test instructor', city: 'Islamabad' } }), 200);
  const j = expect(await api('GET', '/api/me', { token: ctx.instructor }), 200); if (j.profile.status !== 'active') throw new Error(j.profile.status);
});
await step('instructor cannot approve courses or mark invoices paid', async () => {
  expect(await api('PATCH', '/api/admin/courses/x1/status', { token: ctx.instructor, body: { status: 'accepted' } }), 403);
  expect(await api('POST', '/api/admin/invoices/x1/mark-paid', { token: ctx.instructor, body: {} }), 403);
});

console.log('\nCourse lifecycle');
await step('instructor creates a course (starts pending)', async () => {
  const j = expect(await api('POST', '/api/courses', { token: ctx.instructor, body: { title: `Smoke Test Course ${run}`, description: 'Automated smoke-test course. Safe to ignore.', level: 'Beginner', categoryId: 'web-development', language: 'English', duration: '4 weeks', price: 500, discountPrice: 400 } }), 201);
  if (j.status !== 'pending') throw new Error(j.status); ctx.courseId = j.id;
});
await step('invalid category rejected', async () => expect(await api('POST', '/api/courses', { token: ctx.instructor, body: { title: 'Bad category', description: 'Automated smoke-test course.', level: 'Beginner', categoryId: 'does-not-exist', language: 'English', duration: '4 weeks', price: 1 } }), 400, 'invalid_category'));
await step('student cannot invoice a pending course', async () => expect(await api('POST', '/api/invoices', { token: ctx.student, body: { courseIds: [ctx.courseId] } }), 409, 'course_unavailable'));
await step('curriculum: only YouTube/Vimeo links accepted', async () => expect(await api('PUT', `/api/courses/${ctx.courseId}/curriculum`, { token: ctx.instructor, body: { sections: [{ title: 'S', lectures: [{ title: 'L', url: 'https://example.com/v.mp4' }] }] } }), 400, 'invalid_video_url'));
await step('curriculum saved with 2 lectures', async () => {
  const j = expect(await api('PUT', `/api/courses/${ctx.courseId}/curriculum`, { token: ctx.instructor, body: { sections: [{ title: 'Basics', lectures: [{ title: 'Intro', url: 'https://youtu.be/dQw4w9WgXcQ', minutes: 5 }, { title: 'Next', url: 'https://vimeo.com/76979871', minutes: 7 }] }] } }), 200);
  ctx.lectures = j.sections[0].lectures.map((l) => l.id); if (j.lectureCount !== 2) throw new Error('count ' + j.lectureCount);
});
await step('instructor creates a published quiz (2 attempts, pass 60%)', async () => {
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes`, { token: ctx.instructor, body: { title: 'Smoke quiz', maxAttempts: 2, passPercent: 60, published: true, questions: [
    { text: '1+1?', options: ['2', '3'], correctIndex: 0, explanation: 'Basic maths' }, { text: '2+2?', options: ['4', '5'], correctIndex: 0 }] } }), 201);
  ctx.quizId = j.id;
});
await step('instructor creates a published assignment', async () => {
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/assignments`, { token: ctx.instructor, body: { kind: 'assignment', title: 'Smoke assignment', description: 'Write something', dueAt: future(7), maxPoints: 100, published: true } }), 201);
  ctx.assignmentId = j.id;
});
await step('instructor schedules a class, then cancels it', async () => {
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/sessions`, { token: ctx.instructor, body: { title: 'Kick-off', startsAt: future(2), durationMin: 60, link: 'https://meet.example.com/abc' } }), 201);
  expect(await api('DELETE', `/api/courses/${ctx.courseId}/sessions/${j.id}`, { token: ctx.instructor }), 200);
});
await step('another instructor-less student cannot edit the course', async () => expect(await api('PATCH', `/api/courses/${ctx.courseId}`, { token: ctx.student, body: { title: 'Hijack' } }), 403, 'forbidden'));
await step('admin approves the course', async () => expect(await api('PATCH', `/api/admin/courses/${ctx.courseId}/status`, { token: ctx.admin, body: { status: 'accepted' } }), 200));
await step('rejecting requires a reason', async () => expect(await api('PATCH', `/api/admin/courses/${ctx.courseId}/status`, { token: ctx.admin, body: { status: 'rejected' } }), 400));

console.log('\nPayment & enrollment');
await step('student creates invoice: amount computed server-side (discount 400)', async () => {
  const j = expect(await api('POST', '/api/invoices', { token: ctx.student, body: { courseIds: [ctx.courseId] } }), 201);
  if (j.amount !== 400 || j.status !== 'pending') throw new Error(JSON.stringify(j)); ctx.invoiceId = j.id;
});
await step('client-supplied amount is not accepted', async () => expect(await api('POST', '/api/invoices', { token: ctx.student, body: { courseIds: [ctx.courseId], amount: 1 } }), 400, 'validation_error'));
await step('duplicate pending invoice for the same course -> 409', async () => expect(await api('POST', '/api/invoices', { token: ctx.student, body: { courseIds: [ctx.courseId] } }), 409, 'already_invoiced'));
await step('student cannot mark own invoice paid', async () => expect(await api('POST', `/api/admin/invoices/${ctx.invoiceId}/mark-paid`, { token: ctx.student, body: {} }), 403));
await step('student cannot learn before paying', async () => expect(await api('POST', `/api/progress/${ctx.courseId}/lectures/${ctx.lectures[0]}`, { token: ctx.student, body: { completed: true } }), 403, 'not_enrolled'));
await step('admin marks invoice paid -> enrollment created', async () => { const j = expect(await api('POST', `/api/admin/invoices/${ctx.invoiceId}/mark-paid`, { token: ctx.admin, body: { method: 'bank_challan', reference: 'SMOKE-1' } }), 200); if (j.enrolled.length !== 1) throw new Error(JSON.stringify(j)); });
await step('marking paid twice is idempotent (no duplicate enrollment)', async () => { const j = expect(await api('POST', `/api/admin/invoices/${ctx.invoiceId}/mark-paid`, { token: ctx.admin, body: {} }), 200); if (!j.alreadyPaid || j.enrolled.length) throw new Error(JSON.stringify(j)); });
await step('already-enrolled student cannot invoice the course again', async () => expect(await api('POST', '/api/invoices', { token: ctx.student, body: { courseIds: [ctx.courseId] } }), 409, 'already_enrolled'));

console.log('\nLearning');
await step('mark lecture 1 complete -> real progress', async () => { const j = expect(await api('POST', `/api/progress/${ctx.courseId}/lectures/${ctx.lectures[0]}`, { token: ctx.student, body: { completed: true } }), 200); if (!(j.percent > 0)) throw new Error(JSON.stringify(j)); ctx.p1 = j.percent; });
await step('unknown lecture -> 404', async () => expect(await api('POST', `/api/progress/${ctx.courseId}/lectures/nope`, { token: ctx.student, body: { completed: true } }), 404));
await step('quiz attempt 1: wrong answers score 0%, answers stay hidden', async () => {
  const s = expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/attempts`, { token: ctx.student, body: {} }), 201);
  if (JSON.stringify(s).includes('correctIndex')) throw new Error('answers leaked in attempt payload');
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/attempts/${s.attemptId}/submit`, { token: ctx.student, body: { answers: { q1: 1, q2: 1 } } }), 200);
  if (j.percent !== 0 || j.passed || j.attemptsLeft !== 1) throw new Error(JSON.stringify(j));
  if (j.detail.some((x) => 'correctIndex' in x)) throw new Error('correct answers revealed while attempts remain');
});
await step('quiz attempt 2: correct answers pass and reveal explanations', async () => {
  const s = expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/attempts`, { token: ctx.student, body: {} }), 201);
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/attempts/${s.attemptId}/submit`, { token: ctx.student, body: { answers: { q1: 0, q2: 0 } } }), 200);
  if (j.percent !== 100 || !j.passed) throw new Error(JSON.stringify(j));
});
await step('quiz attempt 3 blocked by the attempt limit', async () => expect(await api('POST', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/attempts`, { token: ctx.student, body: {} }), 409, 'attempt_limit'));
await step('student cannot read the answer key; instructor can', async () => {
  expect(await api('GET', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/key`, { token: ctx.student }), 403);
  const j = expect(await api('GET', `/api/courses/${ctx.courseId}/quizzes/${ctx.quizId}/key`, { token: ctx.instructor }), 200); if (j.answers.q1 !== 0) throw new Error('bad key');
});
await step('student submits assignment (note only), can resubmit before grading', async () => {
  expect(await api('PUT', `/api/courses/${ctx.courseId}/assignments/${ctx.assignmentId}/submission`, { token: ctx.student, body: { note: 'First try' } }), 200);
  const j = expect(await api('PUT', `/api/courses/${ctx.courseId}/assignments/${ctx.assignmentId}/submission`, { token: ctx.student, body: { note: 'Second try' } }), 200); if (j.version !== 2) throw new Error('version ' + j.version);
});
await step('file link on a note-only submission -> 404 no_file', async () => expect(await api('POST', '/api/files/url', { token: ctx.student, body: { kind: 'submission', submissionId: `${ctx.assignmentId}_${ctx.studentUid}` } }), 404, 'no_file'));
await step('certificate refused while requirements are incomplete (with checklist)', async () => { const j = expect(await api('POST', `/api/courses/${ctx.courseId}/certificate`, { token: ctx.student, body: {} }), 409, 'not_eligible'); if (!j.error.details?.lectures) throw new Error('no checklist'); });
await step('another instructor/student cannot grade', async () => expect(await api('POST', `/api/submissions/${ctx.assignmentId}_${ctx.studentUid}/grade`, { token: ctx.student, body: { grade: 100 } }), 403));
await step('instructor grades (cannot exceed max)', async () => {
  expect(await api('POST', `/api/submissions/${ctx.assignmentId}_${ctx.studentUid}/grade`, { token: ctx.instructor, body: { grade: 101 } }), 400, 'grade_too_high');
  expect(await api('POST', `/api/submissions/${ctx.assignmentId}_${ctx.studentUid}/grade`, { token: ctx.instructor, body: { grade: 85, feedback: 'Nice' } }), 200);
});
await step('graded work can no longer be resubmitted', async () => expect(await api('PUT', `/api/courses/${ctx.courseId}/assignments/${ctx.assignmentId}/submission`, { token: ctx.student, body: { note: 'Too late' } }), 409, 'already_graded'));
await step('lecture 2 complete -> 100% lectures; certificate eligible', async () => {
  expect(await api('POST', `/api/progress/${ctx.courseId}/lectures/${ctx.lectures[1]}`, { token: ctx.student, body: { completed: true } }), 200);
  const j = expect(await api('GET', `/api/courses/${ctx.courseId}/certificate/eligibility`, { token: ctx.student }), 200); if (!j.eligible) throw new Error(JSON.stringify(j));
});
await step('certificate issued, idempotent, PDF downloads', async () => {
  const j = expect(await api('POST', `/api/courses/${ctx.courseId}/certificate`, { token: ctx.student, body: {} }), 201);
  ctx.certId = j.certificateId; if (!/^ITS-[A-Z2-9]{10}$/.test(ctx.certId)) throw new Error(ctx.certId);
  const again = expect(await api('POST', `/api/courses/${ctx.courseId}/certificate`, { token: ctx.student, body: {} }), 200); if (again.certificateId !== ctx.certId) throw new Error('not idempotent');
  const r = await fetch(`${BASE}/api/certificates/${ctx.certId}/pdf`, { headers: { authorization: `Bearer ${ctx.student}` } });
  const buf = Buffer.from(await r.arrayBuffer()); if (r.status !== 200 || buf.subarray(0, 5).toString() !== '%PDF-') throw new Error(`pdf status ${r.status}`);
  const other = await fetch(`${BASE}/api/certificates/${ctx.certId}/pdf`, { headers: { authorization: `Bearer ${ctx.instructor}` } }); if (other.status !== 403) throw new Error('instructor could download student certificate: ' + other.status);
});

console.log('\nReviews & community');
await step('completed student reviews the course; admin can hide it', async () => {
  expect(await api('POST', `/api/courses/${ctx.courseId}/reviews`, { token: ctx.student, body: { rating: 5, comment: 'Great' } }), 201);
  expect(await api('PATCH', `/api/admin/reviews/${ctx.courseId}_${ctx.studentUid}`, { token: ctx.admin, body: { hidden: true } }), 200);
});
await step('community: post, reply, report (deduplicated), moderate', async () => {
  const p = expect(await api('POST', `/api/courses/${ctx.courseId}/posts`, { token: ctx.student, body: { body: 'Hello class' } }), 201);
  expect(await api('POST', `/api/courses/${ctx.courseId}/posts/${p.id}/replies`, { token: ctx.instructor, body: { body: 'Welcome!' } }), 201);
  expect(await api('POST', `/api/courses/${ctx.courseId}/posts/${p.id}/report`, { token: ctx.student, body: { reason: 'Testing reports' } }), 201);
  const dup = expect(await api('POST', `/api/courses/${ctx.courseId}/posts/${p.id}/report`, { token: ctx.student, body: { reason: 'Testing reports' } }), 200); if (!dup.duplicate) throw new Error('report not deduplicated');
  expect(await api('DELETE', `/api/courses/${ctx.courseId}/posts/${p.id}`, { token: ctx.instructor }), 200);
});

console.log('\nUploads (needs Supabase reachable; failures here must not affect anything above)');
await step('avatar upload can be signed', async () => { const j = expect(await api('POST', '/api/uploads/sign', { token: ctx.student, body: { purpose: 'avatar', contentType: 'image/webp', size: 50000 } }), 200); if (!j.token || !j.path.startsWith(`avatars/${ctx.studentUid}/`)) throw new Error(JSON.stringify(j)); });
await step('SVG and oversize uploads refused', async () => {
  expect(await api('POST', '/api/uploads/sign', { token: ctx.student, body: { purpose: 'avatar', contentType: 'image/svg+xml', size: 1000 } }), 400, 'file_type_not_allowed');
  expect(await api('POST', '/api/uploads/sign', { token: ctx.student, body: { purpose: 'avatar', contentType: 'image/webp', size: 9_000_000 } }), 413, 'file_too_large');
});
await step('student cannot sign instructor/admin upload purposes', async () => { for (const purpose of ['course-thumbnail', 'site-logo']) expect(await api('POST', '/api/uploads/sign', { token: ctx.student, body: { purpose, contentType: 'image/png', size: 1000 } }), 403); });
await step('attaching a path outside your own folder is refused', async () => expect(await api('POST', '/api/me/avatar', { token: ctx.student, body: { path: 'avatars/someone-else/x.png' } }), 400, 'invalid_file_path'));

console.log('\nCleanup');
await step('admin disables the test course and test accounts', async () => {
  expect(await api('PATCH', `/api/admin/courses/${ctx.courseId}/status`, { token: ctx.admin, body: { status: 'disabled' } }), 200);
  expect(await api('PATCH', `/api/admin/users/${ctx.studentUid}`, { token: ctx.admin, body: { status: 'disabled' } }), 200);
  expect(await api('PATCH', `/api/admin/users/${ctx.instructorUid}`, { token: ctx.admin, body: { status: 'disabled' } }), 200);
});
await step('a disabled account\'s old token is refused (403 account_disabled)', async () => expect(await api('GET', '/api/me', { token: ctx.student }), 403, 'account_disabled'));

console.log(`\n${failed === 0 ? 'ALL GOOD' : 'FAILURES'}: ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

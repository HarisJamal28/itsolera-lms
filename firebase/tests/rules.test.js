// Firestore rules tests. Run from the repo root:  npm run rules:test
// Needs Node 22+ and Java 11+ (the Firestore emulator is a Java program).
import { readFileSync } from 'node:fs';
import { test, before, after } from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';

let env;
const db = {}; // one Firestore handle per persona

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-itsolera',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });

  // Seed with rules disabled. Personas:
  //  stuA  student, enrolled in c1 and c4      stuB  student, enrolled in nothing
  //  inst1 instructor owning c1, c2, c4        inst2 instructor owning c3
  //  adm   admin                               ghost signed in but has NO role claim
  await env.withSecurityRulesDisabled(async (ctx) => {
    const s = ctx.firestore();
    await Promise.all([
      s.doc('users/stuA').set({ displayName: 'A', role: 'student' }),
      s.doc('users/stuB').set({ displayName: 'B', role: 'student' }),
      s.doc('users/ghost').set({ displayName: 'G' }),
      s.doc('users/stuA/notifications/n1').set({ title: 'hi', read: false }),
      s.doc('categories/design').set({ name: 'Design' }),
      s.doc('settings/public').set({ siteName: 'ITSolera' }),
      s.doc('settings/payment').set({ bankName: 'X' }),
      s.doc('settings/secret').set({ x: 1 }),
      s.doc('announcements/an1').set({ title: 'Hello', audience: 'all' }),

      s.doc('courses/c1').set({ status: 'accepted', instructorId: 'inst1', title: 'C1' }),
      s.doc('courses/c2').set({ status: 'pending', instructorId: 'inst1', title: 'C2' }),
      s.doc('courses/c3').set({ status: 'accepted', instructorId: 'inst2', title: 'C3' }),
      s.doc('courses/c4').set({ status: 'disabled', instructorId: 'inst1', title: 'C4' }),
      s.doc('courses/c1/content/curriculum').set({ sections: [] }),
      s.doc('courses/c1/quizzes/q1').set({ published: true, title: 'Q1' }),
      s.doc('courses/c1/quizzes/q2').set({ published: false, title: 'Q2 draft' }),
      s.doc('courses/c1/assignments/a1').set({ published: true, kind: 'assignment' }),
      s.doc('courses/c1/assignments/a2').set({ published: false, kind: 'assignment' }),
      s.doc('courses/c1/sessions/s1').set({ status: 'scheduled' }),
      s.doc('courses/c1/posts/p1').set({ status: 'visible', body: 'hi' }),
      s.doc('courses/c1/posts/p2').set({ status: 'removed', body: 'bad' }),
      s.doc('courses/c1/posts/p1/replies/r1').set({ status: 'visible', body: 'yo' }),
      s.doc('courses/c1/posts/p1/replies/r2').set({ status: 'removed', body: 'bad' }),

      s.doc('enrollments/stuA_c1').set({ userId: 'stuA', courseId: 'c1', instructorId: 'inst1' }),
      s.doc('enrollments/stuA_c4').set({ userId: 'stuA', courseId: 'c4', instructorId: 'inst1' }),
      s.doc('progress/stuA_c1').set({ userId: 'stuA', courseId: 'c1', instructorId: 'inst1' }),
      s.doc('results/stuA_c1').set({ userId: 'stuA', courseId: 'c1', instructorId: 'inst1' }),
      s.doc('quizAttempts/at1').set({ userId: 'stuA', quizId: 'q1', instructorId: 'inst1' }),
      s.doc('submissions/a1_stuA').set({ userId: 'stuA', assignmentId: 'a1', instructorId: 'inst1' }),
      s.doc('quizKeys/q1').set({ answers: { 1: 0 } }),

      s.doc('invoices/i1').set({ userId: 'stuA', amount: 100, status: 'pending' }),
      s.doc('invoices/i2').set({ userId: 'stuB', amount: 200, status: 'pending' }),
      s.doc('counters/invoices').set({ next: 5 }),
      s.doc('fileCleanup/f1').set({ path: 'x' }),

      s.doc('reviews/c1_stuA').set({ courseId: 'c1', userId: 'stuA', hidden: false, rating: 5 }),
      s.doc('reviews/c1_stuB').set({ courseId: 'c1', userId: 'stuB', hidden: true, rating: 1 }),
      s.doc('reports/rp1').set({ instructorId: 'inst1', courseId: 'c1', status: 'open' }),
      s.doc('certificates/ITS-AAA').set({ userId: 'stuA', courseId: 'c1' }),
      s.doc('certificateVerifications/ITS-AAA').set({ studentName: 'A', revoked: false }),
    ]);
  });

  db.anon  = env.unauthenticatedContext().firestore();
  db.stuA  = env.authenticatedContext('stuA',  { role: 'student' }).firestore();
  db.stuB  = env.authenticatedContext('stuB',  { role: 'student' }).firestore();
  db.inst1 = env.authenticatedContext('inst1', { role: 'instructor' }).firestore();
  db.inst2 = env.authenticatedContext('inst2', { role: 'instructor' }).firestore();
  db.adm   = env.authenticatedContext('adm',   { role: 'admin' }).firestore();
  db.ghost = env.authenticatedContext('ghost').firestore(); // no role claim
});

after(async () => { await env?.cleanup(); });

// [label, 'ok' | 'fail', (db) => promise]
const get = (p) => (d) => d.doc(p).get();
const list = (p, ...w) => (d) => w.reduce((q, [f, op, v]) => q.where(f, op, v), d.collection(p)).get();

const cases = [
  // ---- no client writes, ever (role-escalation attempts first)
  ['student cannot make themselves admin',          'stuA', 'fail', (d) => d.doc('users/stuA').update({ role: 'admin' })],
  ['student cannot edit own profile directly',      'stuA', 'fail', (d) => d.doc('users/stuA').update({ displayName: 'X' })],
  ['student cannot create an invoice (amount 0)',   'stuA', 'fail', (d) => d.doc('invoices/hack').set({ userId: 'stuA', amount: 0, status: 'paid' })],
  ['student cannot mark own invoice paid',          'stuA', 'fail', (d) => d.doc('invoices/i1').update({ status: 'paid' })],
  ['student cannot self-enroll',                    'stuB', 'fail', (d) => d.doc('enrollments/stuB_c1').set({ userId: 'stuB', courseId: 'c1', instructorId: 'inst1' })],
  ['instructor cannot approve own course',          'inst1','fail', (d) => d.doc('courses/c2').update({ status: 'accepted' })],
  ['admin cannot write from the browser either',    'adm',  'fail', (d) => d.doc('courses/c9').set({ status: 'accepted' })],
  ['nobody can write quiz keys',                    'adm',  'fail', (d) => d.doc('quizKeys/q1').set({ answers: {} })],

  // ---- default deny
  ['admin cannot read an unknown collection',       'adm',  'fail', get('somethingElse/x')],
  ['admin cannot read non-public settings doc',     'adm',  'fail', get('settings/secret')],

  // ---- users
  ['student reads own user doc',                    'stuA', 'ok',   get('users/stuA')],
  ['student cannot read another user',              'stuA', 'fail', get('users/stuB')],
  ['instructor cannot read a student user doc',     'inst1','fail', get('users/stuA')],
  ['admin reads any user',                          'adm',  'ok',   get('users/stuB')],
  ['no-claim user CAN read own user doc',           'ghost','ok',   get('users/ghost')],
  ['no-claim user cannot read categories',          'ghost','fail', get('categories/design')],
  ['student reads own notifications',               'stuA', 'ok',   list('users/stuA/notifications')],
  ['student cannot read others notifications',      'stuB', 'fail', list('users/stuA/notifications')],

  // ---- reference & site
  ['signed-in role user reads categories',          'stuB', 'ok',   get('categories/design')],
  ['anonymous cannot read categories',              'anon', 'fail', get('categories/design')],
  ['anonymous reads public settings',               'anon', 'ok',   get('settings/public')],
  ['anonymous cannot read payment settings',        'anon', 'fail', get('settings/payment')],
  ['student reads payment settings',                'stuB', 'ok',   get('settings/payment')],
  ['no-claim user cannot read payment settings',    'ghost','fail', get('settings/payment')],
  ['student reads announcements',                   'stuA', 'ok',   get('announcements/an1')],
  ['anonymous cannot read announcements',           'anon', 'fail', get('announcements/an1')],

  // ---- courses
  ['anonymous cannot read a course',                'anon', 'fail', get('courses/c1')],
  ['student reads an accepted course',              'stuB', 'ok',   get('courses/c1')],
  ['student cannot read a pending course',          'stuB', 'fail', get('courses/c2')],
  ['catalog query (status==accepted) works',        'stuB', 'ok',   list('courses', ['status', '==', 'accepted'])],
  ['unfiltered course list is denied',              'stuB', 'fail', list('courses')],
  ['student cannot list pending courses',           'stuB', 'fail', list('courses', ['status', '==', 'pending'])],
  ['owner reads own pending course',                'inst1','ok',   get('courses/c2')],
  ['other instructor cannot read it',               'inst2','fail', get('courses/c2')],
  ['owner lists own courses',                       'inst1','ok',   list('courses', ['instructorId', '==', 'inst1'])],
  ['instructor cannot list another instructors courses', 'inst2', 'fail', list('courses', ['instructorId', '==', 'inst1'])],
  ['admin reads pending course',                    'adm',  'ok',   get('courses/c2')],
  ['enrolled student keeps access to a disabled course', 'stuA', 'ok', get('courses/c4')],
  ['non-enrolled student cannot read disabled course',   'stuB', 'fail', get('courses/c4')],

  // ---- gated course content
  ['enrolled student reads curriculum',             'stuA', 'ok',   get('courses/c1/content/curriculum')],
  ['non-enrolled student cannot read curriculum',   'stuB', 'fail', get('courses/c1/content/curriculum')],
  ['owner reads curriculum',                        'inst1','ok',   get('courses/c1/content/curriculum')],
  ['other instructor cannot read curriculum',       'inst2','fail', get('courses/c1/content/curriculum')],
  ['admin reads curriculum',                        'adm',  'ok',   get('courses/c1/content/curriculum')],
  ['enrolled student lists published quizzes',      'stuA', 'ok',   list('courses/c1/quizzes', ['published', '==', true])],
  ['enrolled student cannot list all quizzes',      'stuA', 'fail', list('courses/c1/quizzes')],
  ['enrolled student cannot read a draft quiz',     'stuA', 'fail', get('courses/c1/quizzes/q2')],
  ['non-enrolled student cannot list quizzes',      'stuB', 'fail', list('courses/c1/quizzes', ['published', '==', true])],
  ['owner lists all quizzes incl. drafts',          'inst1','ok',   list('courses/c1/quizzes')],
  ['other instructor cannot list quizzes',          'inst2','fail', list('courses/c1/quizzes')],
  ['enrolled student reads published assignment',   'stuA', 'ok',   get('courses/c1/assignments/a1')],
  ['enrolled student cannot read draft assignment', 'stuA', 'fail', get('courses/c1/assignments/a2')],
  ['non-enrolled student cannot read assignment',   'stuB', 'fail', get('courses/c1/assignments/a1')],
  ['enrolled student reads sessions',               'stuA', 'ok',   list('courses/c1/sessions')],
  ['non-enrolled student cannot read sessions',     'stuB', 'fail', list('courses/c1/sessions')],
  ['quiz answers are unreadable by students',       'stuA', 'fail', get('quizKeys/q1')],
  ['quiz answers are unreadable by the owner',      'inst1','fail', get('quizKeys/q1')],
  ['quiz answers are unreadable by admin',          'adm',  'fail', get('quizKeys/q1')],

  // ---- community
  ['enrolled student lists visible posts',          'stuA', 'ok',   list('courses/c1/posts', ['status', '==', 'visible'])],
  ['enrolled student cannot list removed posts',    'stuA', 'fail', list('courses/c1/posts')],
  ['non-enrolled student cannot read posts',        'stuB', 'fail', list('courses/c1/posts', ['status', '==', 'visible'])],
  ['owner sees removed posts',                      'inst1','ok',   list('courses/c1/posts')],
  ['admin sees removed posts',                      'adm',  'ok',   list('courses/c1/posts')],
  ['enrolled student lists visible replies',        'stuA', 'ok',   list('courses/c1/posts/p1/replies', ['status', '==', 'visible'])],
  ['enrolled student cannot read removed reply',    'stuA', 'fail', get('courses/c1/posts/p1/replies/r2')],

  // ---- learner records
  ['student reads own enrollment',                  'stuA', 'ok',   get('enrollments/stuA_c1')],
  ['student cannot read someone elses enrollment',  'stuB', 'fail', get('enrollments/stuA_c1')],
  ['student lists own enrollments',                 'stuA', 'ok',   list('enrollments', ['userId', '==', 'stuA'])],
  ['student cannot list all enrollments',           'stuA', 'fail', list('enrollments')],
  ['instructor lists own students enrollments',     'inst1','ok',   list('enrollments', ['instructorId', '==', 'inst1'])],
  ['instructor cannot read another teachers student', 'inst2', 'fail', get('enrollments/stuA_c1')],
  ['admin reads any enrollment',                    'adm',  'ok',   get('enrollments/stuA_c1')],
  ['student reads own progress',                    'stuA', 'ok',   get('progress/stuA_c1')],
  ['other student cannot read progress',            'stuB', 'fail', get('progress/stuA_c1')],
  ['student reads own results',                     'stuA', 'ok',   get('results/stuA_c1')],
  ['other instructor cannot read results',          'inst2','fail', get('results/stuA_c1')],
  ['owner instructor reads results',                'inst1','ok',   get('results/stuA_c1')],
  ['student reads own quiz attempt',                'stuA', 'ok',   get('quizAttempts/at1')],
  ['other student cannot read quiz attempt',        'stuB', 'fail', get('quizAttempts/at1')],
  ['owner instructor reads quiz attempt',           'inst1','ok',   get('quizAttempts/at1')],
  ['student reads own submission',                  'stuA', 'ok',   get('submissions/a1_stuA')],
  ['other student cannot read submission',          'stuB', 'fail', get('submissions/a1_stuA')],
  ['owner instructor reads submission',             'inst1','ok',   get('submissions/a1_stuA')],
  ['other instructor cannot read submission',       'inst2','fail', get('submissions/a1_stuA')],

  // ---- invoices
  ['student reads own invoice',                     'stuA', 'ok',   get('invoices/i1')],
  ['student cannot read another invoice',           'stuA', 'fail', get('invoices/i2')],
  ['student lists own invoices',                    'stuA', 'ok',   list('invoices', ['userId', '==', 'stuA'])],
  ['student cannot list all invoices',              'stuA', 'fail', list('invoices')],
  ['instructor cannot read invoices',               'inst1','fail', get('invoices/i1')],
  ['admin reads any invoice',                       'adm',  'ok',   get('invoices/i2')],
  ['admin lists paid invoices (earnings)',          'adm',  'ok',   list('invoices', ['status', '==', 'pending'])],

  // ---- reviews, reports
  ['student lists visible reviews of a course',     'stuB', 'ok',   list('reviews', ['courseId', '==', 'c1'], ['hidden', '==', false])],
  ['student cannot list hidden reviews',            'stuB', 'fail', list('reviews', ['courseId', '==', 'c1'])],
  ['student cannot read someone elses hidden review','stuA', 'fail', get('reviews/c1_stuB')],
  ['author reads own hidden review',                'stuB', 'ok',   get('reviews/c1_stuB')],
  ['admin reads hidden review',                     'adm',  'ok',   get('reviews/c1_stuB')],
  ['owner instructor reads reports',                'inst1','ok',   get('reports/rp1')],
  ['other instructor cannot read reports',          'inst2','fail', get('reports/rp1')],
  ['student cannot read reports',                   'stuA', 'fail', get('reports/rp1')],
  ['admin reads reports',                           'adm',  'ok',   get('reports/rp1')],

  // ---- certificates
  ['student reads own certificate',                 'stuA', 'ok',   get('certificates/ITS-AAA')],
  ['other student cannot read certificate',         'stuB', 'fail', get('certificates/ITS-AAA')],
  ['anyone can GET a verification record',          'anon', 'ok',   get('certificateVerifications/ITS-AAA')],
  ['nobody can LIST verification records',          'anon', 'fail', list('certificateVerifications')],
  ['admin cannot LIST verification records',        'adm',  'fail', list('certificateVerifications')],

  // ---- server-only
  ['admin cannot read counters',                    'adm',  'fail', get('counters/invoices')],
  ['admin cannot read fileCleanup',                 'adm',  'fail', get('fileCleanup/f1')],
];

for (const [label, who, expected, fn] of cases) {
  test(`${who}: ${label}`, async () => {
    const run = fn(db[who]);
    await (expected === 'ok' ? assertSucceeds(run) : assertFails(run));
  });
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  effectivePrice, computeProgress, scoreQuiz, overallScore, evaluateCertificate,
  canTransitionCourse, applyRating, invoiceNumber,
} from '../src/lib/rules.js';
import { parseVideoUrl } from '../src/lib/video.js';
import { newCertificateId, CERT_ID_RE } from '../src/lib/ids.js';
import { PURPOSES, checkFile, limitsFor, newPath, pathBelongs, pathPrefix } from '../src/lib/uploadPolicy.js';
import { normalizePrivateKey, appEnv, EnvError } from '../src/config/env.js';
import { buildCertificatePdf, pdfSafe } from '../src/services/certificatePdf.js';
import { serialize } from '../src/lib/serialize.js';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test('effectivePrice uses the discount only when it is lower', () => {
  assert.equal(effectivePrice({ price: 100, discountPrice: 80 }), 80);
  assert.equal(effectivePrice({ price: 100, discountPrice: null }), 100);
  assert.equal(effectivePrice({ price: 100, discountPrice: 100 }), 100);
  assert.equal(effectivePrice({ price: 100, discountPrice: 150 }), 100);
  assert.equal(effectivePrice({ price: 0 }), 0);
  assert.equal(effectivePrice({ price: 100, discountPrice: 0 }), 0);
});

test('computeProgress: weights re-normalise over the kinds of work a course has', () => {
  assert.equal(computeProgress({}), 0);
  assert.equal(computeProgress({ lecturesDone: 5, lecturesTotal: 10 }), 50);
  assert.equal(computeProgress({ lecturesDone: 10, lecturesTotal: 10 }), 100);
  const results = { quizzes: { q1: { passed: true }, q2: { passed: false } }, assessments: { a1: { submitted: true } } };
  // lectures 10/10 (50) + quizzes 1/2 (12.5) + assessments 1/1 (25) = 87.5 of 100 -> 88
  assert.equal(computeProgress({ lecturesDone: 10, lecturesTotal: 10, quizIds: ['q1', 'q2'], assessmentIds: ['a1'], results }), 88);
  // no quizzes in course: lectures 50% weight 50 + assessments 100% weight 25 => (25+25)/75
  assert.equal(computeProgress({ lecturesDone: 5, lecturesTotal: 10, assessmentIds: ['a1'], results }), 67);
  // stale ids in results (unpublished quiz) must not inflate progress
  assert.equal(computeProgress({ quizIds: ['q1'], results: { quizzes: { q1: { passed: true }, gone: { passed: true } } } }), 100);
  assert.equal(computeProgress({ lecturesDone: 99, lecturesTotal: 10 }), 100); // clamped
});

test('scoreQuiz scores on the server and ignores junk answers', () => {
  const qs = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }];
  const key = { q1: 0, q2: 2, q3: 1, q4: 3 };
  assert.deepEqual(scoreQuiz(qs, key, { q1: 0, q2: 2, q3: 1, q4: 3 }), { correct: 4, total: 4, percent: 100, detail: qs.map((q) => ({ questionId: q.id, correct: true })) });
  const r = scoreQuiz(qs, key, { q1: 0, q2: 1, q3: '1', q4: undefined, zz: 9 });
  assert.equal(r.correct, 1);
  assert.equal(r.percent, 25);
  assert.equal(scoreQuiz(qs, key, {}).percent, 0);
  assert.equal(scoreQuiz([], {}, {}).percent, 0);
});

test('overallScore averages quiz bests and graded work only', () => {
  assert.equal(overallScore({}), null);
  assert.equal(overallScore({ quizzes: { a: { best: 80 } }, assessments: { x: { graded: true, grade: 40, max: 50 }, y: { graded: false, max: 100 } } }), 80);
  assert.equal(overallScore({ quizzes: { a: { best: 100 } }, assessments: { x: { graded: true, grade: 0, max: 100 } } }), 50);
});

test('evaluateCertificate: the proposed completion rules', () => {
  const lectureIds = ['l1', 'l2', 'l3', 'l4', 'l5'];
  const quizzes = [{ id: 'q1', title: 'Q1', required: true }, { id: 'q2', title: 'Optional', required: false }];
  const assessments = [{ id: 'a1', title: 'HW', kind: 'assignment', required: true }, { id: 'p1', title: 'Final', kind: 'project', required: true }];
  const full = { quizzes: { q1: { passed: true, best: 90 } }, assessments: { a1: { submitted: true, graded: true, grade: 70, max: 100 }, p1: { submitted: true, graded: true, grade: 25, max: 50 } } };

  const ok = evaluateCertificate({ lectureIds, completedLectures: ['l1', 'l2', 'l3', 'l4'], quizzes, assessments, results: full });
  assert.equal(ok.eligible, true);                       // exactly 80% lectures, 50% on the project

  const lowLectures = evaluateCertificate({ lectureIds, completedLectures: ['l1', 'l2', 'l3'], quizzes, assessments, results: full });
  assert.equal(lowLectures.eligible, false); assert.equal(lowLectures.lectures.percent, 60);

  const noQuiz = evaluateCertificate({ lectureIds, completedLectures: lectureIds, quizzes, assessments, results: { ...full, quizzes: {} } });
  assert.equal(noQuiz.eligible, false); assert.equal(noQuiz.quizzes[0].ok, false);

  const ungraded = evaluateCertificate({ lectureIds, completedLectures: lectureIds, quizzes, assessments,
    results: { ...full, assessments: { ...full.assessments, p1: { submitted: true, graded: false, max: 50 } } } });
  assert.equal(ungraded.eligible, false);

  const poor = evaluateCertificate({ lectureIds, completedLectures: lectureIds, quizzes, assessments,
    results: { ...full, assessments: { ...full.assessments, a1: { submitted: true, graded: true, grade: 49, max: 100 } } } });
  assert.equal(poor.eligible, false); assert.equal(poor.assessments[0].percent, 49);

  assert.equal(evaluateCertificate({}).eligible, false);  // a course with nothing to complete cannot certify
  assert.equal(evaluateCertificate({ lectureIds: ['l1'], completedLectures: ['l1', 'removed'] }).eligible, true);
});

test('course status transitions', () => {
  assert.ok(canTransitionCourse('pending', 'accepted'));
  assert.ok(canTransitionCourse('pending', 'rejected'));
  assert.ok(canTransitionCourse('accepted', 'disabled'));
  assert.ok(canTransitionCourse('disabled', 'accepted'));
  assert.ok(!canTransitionCourse('accepted', 'accepted'));
  assert.ok(!canTransitionCourse('accepted', 'rejected'));
  assert.ok(!canTransitionCourse('pending', 'disabled'));
  assert.ok(!canTransitionCourse('nonsense', 'accepted'));
});

test('applyRating keeps aggregates consistent through add / edit / hide / show', () => {
  let a = applyRating({ sum: 0, count: 0 }, null, 5);           assert.deepEqual(a, { ratingSum: 5, ratingCount: 1, ratingAvg: 5 });
  a = applyRating({ sum: a.ratingSum, count: a.ratingCount }, null, 3); assert.deepEqual(a, { ratingSum: 8, ratingCount: 2, ratingAvg: 4 });
  a = applyRating({ sum: a.ratingSum, count: a.ratingCount }, 3, 4);    assert.deepEqual(a, { ratingSum: 9, ratingCount: 2, ratingAvg: 4.5 });
  a = applyRating({ sum: a.ratingSum, count: a.ratingCount }, 4, null); assert.deepEqual(a, { ratingSum: 5, ratingCount: 1, ratingAvg: 5 });
  a = applyRating({ sum: a.ratingSum, count: a.ratingCount }, 5, null); assert.deepEqual(a, { ratingSum: 0, ratingCount: 0, ratingAvg: 0 });
});

test('invoiceNumber format', () => assert.equal(invoiceNumber(2026, 123), 'ITS-2026-000123'));

test('parseVideoUrl accepts YouTube/Vimeo only', () => {
  const yt = (u) => parseVideoUrl(u);
  assert.deepEqual(yt('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), { provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(yt('https://youtu.be/dQw4w9WgXcQ?si=abc'), { provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(yt('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), { provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(yt('https://www.youtube.com/embed/dQw4w9WgXcQ'), { provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(yt('https://www.youtube.com/shorts/dQw4w9WgXcQ'), { provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(yt('https://vimeo.com/76979871'), { provider: 'vimeo', videoId: '76979871' });
  assert.deepEqual(yt('https://player.vimeo.com/video/76979871?h=abcdef1234'), { provider: 'vimeo', videoId: '76979871', hash: 'abcdef1234' });
  assert.deepEqual(yt('https://vimeo.com/76979871/abcdef1234'), { provider: 'vimeo', videoId: '76979871', hash: 'abcdef1234' });
  for (const bad of ['http://youtu.be/dQw4w9WgXcQ', 'https://evil.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short', 'https://vimeo.com/abc', 'javascript:alert(1)', 'not a url', '', 'https://example.com/video.mp4']) {
    assert.equal(parseVideoUrl(bad), null, bad);
  }
});

test('certificate ids: format, alphabet and uniqueness', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) { const c = newCertificateId(); assert.match(c, CERT_ID_RE); seen.add(c); }
  assert.equal(seen.size, 2000);
  assert.ok(!CERT_ID_RE.test('ITS-0000000000')); assert.ok(!CERT_ID_RE.test('its-ABCDEFGHJK')); assert.ok(!CERT_ID_RE.test('ITS-ABC'));
});

test('upload policy: roles, types, sizes', () => {
  const MB = 1024 * 1024;
  assert.ok(checkFile('avatar', 'image/webp', 100 * 1024).ok);
  assert.equal(checkFile('avatar', 'image/webp', 300 * 1024).code, 'file_too_large');
  assert.equal(checkFile('avatar', 'application/pdf', 1000).code, 'file_type_not_allowed');
  assert.equal(checkFile('avatar', 'image/svg+xml', 1000).code, 'file_type_not_allowed');       // SVG can carry scripts
  assert.equal(checkFile('avatar', 'image/webp', 0).code, 'file_empty');
  assert.ok(checkFile('submission', 'application/pdf', 5 * MB).ok);
  assert.equal(checkFile('submission', 'application/pdf', 5 * MB + 1).code, 'file_too_large');
  assert.equal(checkFile('submission', 'application/zip', MB, { kind: 'assignment' }).code, 'file_type_not_allowed');
  assert.ok(checkFile('submission', 'application/zip', 10 * MB, { kind: 'project' }).ok);
  assert.equal(limitsFor('submission', { kind: 'project' }).maxBytes, 10 * MB);
  assert.deepEqual(PURPOSES.submission.roles, ['student']);
  assert.deepEqual(PURPOSES['site-logo'].roles, ['admin']);
  assert.ok(!('certificate' in PURPOSES));                                                      // certificates are never browser-uploaded
});

test('upload paths are generated server-side and ownership-checked', () => {
  const ctx = { courseId: 'c1', assignmentId: 'a1', invoiceId: 'i1' };
  const p = newPath('submission', ctx, 'u1', 'application/pdf');
  assert.match(p, /^submissions\/c1\/a1\/u1\/[0-9a-f-]{36}\.pdf$/);
  assert.ok(pathBelongs('submission', p, ctx, 'u1'));
  assert.ok(!pathBelongs('submission', p, ctx, 'u2'));                                           // someone else's folder
  assert.ok(!pathBelongs('submission', p, { ...ctx, assignmentId: 'a2' }, 'u1'));
  assert.ok(!pathBelongs('submission', 'submissions/c1/a1/u1/../u2/x.pdf', ctx, 'u1'));          // traversal
  assert.ok(!pathBelongs('submission', 'submissions/c1/a1/u1/x y.pdf', ctx, 'u1'));
  assert.ok(!pathBelongs('avatar', 'thumbnails/u1/x.png', {}, 'u1'));                            // wrong purpose
  assert.ok(pathBelongs('avatar', newPath('avatar', {}, 'u1', 'image/png'), {}, 'u1'));
  assert.equal(pathPrefix('invoice-proof', ctx, 'u1'), 'invoice-proofs/u1/i1/');
  assert.ok(!pathBelongs('avatar', undefined, {}, 'u1'));
});

test('env helpers: private key newline fix and origin normalisation', () => {
  assert.equal(normalizePrivateKey('-----BEGIN-----\\nABC\\n-----END-----\\n'), '-----BEGIN-----\nABC\n-----END-----\n');
  assert.equal(normalizePrivateKey('"-----BEGIN-----\\nABC\\n"'), '-----BEGIN-----\nABC\n');
  assert.equal(normalizePrivateKey('already\nreal\nnewlines'), 'already\nreal\nnewlines');
  const keep = { ...process.env };
  process.env.ALLOWED_ORIGINS = 'http://localhost:5173/ , https://harisjamal28.github.io/itsolera-lms/';
  assert.deepEqual(appEnv().origins, ['http://localhost:5173', 'https://harisjamal28.github.io']);
  process.env.ALLOWED_ORIGINS = 'not-an-origin';
  assert.throws(() => appEnv(), EnvError);
  process.env.ALLOWED_ORIGINS = keep.ALLOWED_ORIGINS ?? '';
});

test('serialize converts Timestamps and Dates, never leaks undefined', () => {
  const ts = { toDate: () => new Date('2026-01-02T03:04:05.000Z') };
  assert.deepEqual(serialize({ a: ts, b: [ts], c: { d: undefined }, e: 1 }), { a: '2026-01-02T03:04:05.000Z', b: ['2026-01-02T03:04:05.000Z'], c: { d: null }, e: 1 });
});

test('certificate PDF renders (also for names the standard fonts cannot encode)', async () => {
  for (const name of ['Haris Jamal', 'حارث جمال', 'Zoë Ålesund 🎓']) {
    const bytes = await buildCertificatePdf({
      certificateId: 'ITS-ABCDEFGHJK', studentName: name, courseTitle: 'A very long course title '.repeat(6).trim(),
      instructorName: 'Instructor Sam', issuedAt: new Date('2026-12-19T10:00:00Z'),
      verifyUrl: 'https://harisjamal28.github.io/itsolera-lms/#/verify/ITS-ABCDEFGHJK', signatory: { name: 'Director', title: 'CEO' },
    });
    assert.equal(Buffer.from(bytes).subarray(0, 5).toString(), '%PDF-');
    assert.ok(bytes.length > 5000);
    const reread = await PDFDocument.load(bytes);
    assert.equal(reread.getPageCount(), 1);
  }
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  assert.equal(pdfSafe('Ali', font), 'Ali');
  assert.equal(pdfSafe('Aج', font), 'A?');
});

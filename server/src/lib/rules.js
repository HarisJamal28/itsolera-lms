// Pure business rules (no I/O) so they can be unit-tested.

export const LECTURE_COMPLETE_PERCENT = 80;   // certificate: lectures done
export const ASSESSMENT_PASS_PERCENT = 50;    // certificate: graded work
export const WEIGHTS = { lectures: 50, quizzes: 25, assessments: 25 };

export const round1 = (n) => Math.round(n * 10) / 10;

/** Discount applies only when it is lower than the list price. */
export function effectivePrice(course) {
  const { price = 0, discountPrice = null } = course;
  return discountPrice !== null && discountPrice !== undefined && discountPrice < price ? discountPrice : price;
}

/**
 * Overall progress %. Weights are re-normalised over the kinds of work the course actually has.
 * quizIds / assessmentIds are the course's PUBLISHED items; results hold the student's records.
 */
export function computeProgress({ lecturesDone = 0, lecturesTotal = 0, quizIds = [], assessmentIds = [], results = {} }) {
  const parts = [];
  if (lecturesTotal > 0) parts.push([WEIGHTS.lectures, Math.min(lecturesDone, lecturesTotal) / lecturesTotal]);
  if (quizIds.length > 0) {
    const passed = quizIds.filter((id) => results.quizzes?.[id]?.passed).length;
    parts.push([WEIGHTS.quizzes, passed / quizIds.length]);
  }
  if (assessmentIds.length > 0) {
    const sent = assessmentIds.filter((id) => results.assessments?.[id]?.submitted).length;
    parts.push([WEIGHTS.assessments, sent / assessmentIds.length]);
  }
  const wsum = parts.reduce((a, [w]) => a + w, 0);
  if (!wsum) return 0;
  return Math.round(parts.reduce((a, [w, f]) => a + w * f, 0) / wsum * 100);
}

/** Server-side quiz scoring. `given` maps questionId -> chosen option index. */
export function scoreQuiz(questions, keyAnswers, given = {}) {
  let correct = 0;
  const detail = questions.map((q) => {
    const ok = Number.isInteger(given[q.id]) && given[q.id] === keyAnswers[q.id];
    if (ok) correct += 1;
    return { questionId: q.id, correct: ok };
  });
  const total = questions.length;
  return { correct, total, percent: total ? Math.round((correct / total) * 100) : 0, detail };
}

/** Mean of quiz best-% and graded assignment/project % (null when nothing is scored yet). */
export function overallScore(results = {}) {
  const pcts = [];
  for (const q of Object.values(results.quizzes ?? {})) if (typeof q.best === 'number') pcts.push(q.best);
  for (const a of Object.values(results.assessments ?? {})) {
    if (a.graded && a.max > 0) pcts.push((a.grade / a.max) * 100);
  }
  return pcts.length ? Math.round(pcts.reduce((x, y) => x + y, 0) / pcts.length) : null;
}

/**
 * Certificate eligibility. Required: >=80% lectures, every REQUIRED published quiz passed,
 * every REQUIRED published assignment/project graded at >=50%.
 */
export function evaluateCertificate({ lectureIds = [], completedLectures = [], quizzes = [], assessments = [], results = {} }) {
  const total = lectureIds.length;
  const done = completedLectures.filter((id) => lectureIds.includes(id)).length;
  const percent = total ? Math.round((done / total) * 100) : 100;
  const lectures = { done, total, percent, requiredPercent: LECTURE_COMPLETE_PERCENT, ok: total === 0 || percent >= LECTURE_COMPLETE_PERCENT };

  const quizItems = quizzes.filter((q) => q.required).map((q) => {
    const r = results.quizzes?.[q.id];
    return { id: q.id, title: q.title, best: r?.best ?? null, passed: !!r?.passed, ok: !!r?.passed };
  });
  const assessmentItems = assessments.filter((a) => a.required).map((a) => {
    const r = results.assessments?.[a.id];
    const pct = r?.graded && r.max > 0 ? Math.round((r.grade / r.max) * 100) : null;
    return { id: a.id, title: a.title, kind: a.kind, submitted: !!r?.submitted, graded: !!r?.graded, percent: pct, requiredPercent: ASSESSMENT_PASS_PERCENT, ok: pct !== null && pct >= ASSESSMENT_PASS_PERCENT };
  });

  const hasRequirements = total > 0 || quizItems.length > 0 || assessmentItems.length > 0;
  const eligible = hasRequirements && lectures.ok && quizItems.every((x) => x.ok) && assessmentItems.every((x) => x.ok);
  return { eligible, hasRequirements, lectures, quizzes: quizItems, assessments: assessmentItems };
}

const TRANSITIONS = {
  pending: ['accepted', 'rejected'],
  rejected: ['accepted'],
  accepted: ['disabled'],
  disabled: ['accepted'],
};
export const canTransitionCourse = (from, to) => (TRANSITIONS[from] ?? []).includes(to);

/** Keeps ratingSum/ratingCount/ratingAvg consistent when a review is added, changed, hidden or shown. */
export function applyRating({ sum = 0, count = 0 }, oldRating, newRating) {
  if (oldRating != null) { sum -= oldRating; count -= 1; }
  if (newRating != null) { sum += newRating; count += 1; }
  return { ratingSum: sum, ratingCount: count, ratingAvg: count ? round1(sum / count) : 0 };
}

export function invoiceNumber(year, n) {
  return `ITS-${year}-${String(n).padStart(6, '0')}`;
}

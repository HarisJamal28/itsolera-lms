import { FieldValue } from '../lib/firebase.js';
import { computeProgress, overallScore } from '../lib/rules.js';

/** Recompute the enrollment progress snapshot from already-read docs. */
export function snapshotProgress({ course, progress, results }) {
  const lecturesDone = Math.min((progress?.completedLectures ?? []).length, course.lectureCount ?? 0);
  return {
    percent: computeProgress({
      lecturesDone, lecturesTotal: course.lectureCount ?? 0,
      quizIds: course.quizIds ?? [], assessmentIds: course.assessmentIds ?? [], results: results ?? {},
    }),
    lecturesDone,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

export { overallScore };

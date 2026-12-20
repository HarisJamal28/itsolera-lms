import { FieldValue } from '../lib/firebase.js';

/**
 * Writes enrollments for the given invoice items INSIDE a transaction. Call only after all reads.
 * Idempotent: items whose enrollment already exists are skipped.
 * Returns the ids of enrollments created.
 */
export function writeEnrollments(tx, d, { userId, studentName, invoiceId, items, courseById, existingIds }) {
  const created = [];
  const perInstructor = new Map();
  for (const it of items) {
    const enrId = `${userId}_${it.courseId}`;
    if (existingIds.has(enrId)) continue;
    const course = courseById.get(it.courseId);
    tx.set(d.doc(`enrollments/${enrId}`), {
      userId, courseId: it.courseId, courseTitle: course.title, instructorId: course.instructorId,
      studentName, invoiceId, status: 'active',
      progress: { percent: 0, lecturesDone: 0, updatedAt: FieldValue.serverTimestamp() },
      enrolledAt: FieldValue.serverTimestamp(), completedAt: null, certificateId: null,
    });
    tx.update(d.doc(`courses/${it.courseId}`), { enrollmentCount: FieldValue.increment(1) });
    perInstructor.set(course.instructorId, (perInstructor.get(course.instructorId) ?? 0) + 1);
    created.push(enrId);
  }
  // One increment per instructor (not per item) so two writes never race on the same doc.
  for (const [instructorId, n] of perInstructor) {
    tx.update(d.doc(`users/${instructorId}`), { 'stats.enrollments': FieldValue.increment(n) });
  }
  return created;
}

import { db } from '../lib/firebase.js';
import { HttpError, notFound } from '../lib/errors.js';

export async function getCourse(courseId) {
  const snap = await db().doc(`courses/${courseId}`).get();
  if (!snap.exists) throw notFound('Course');
  return { ref: snap.ref, id: snap.id, data: snap.data() };
}

/** The signed-in instructor must own the course (admins too, when allowAdmin). */
export async function getOwnedCourse(courseId, user, { allowAdmin = false, allowDisabled = false } = {}) {
  const c = await getCourse(courseId);
  const owner = user.role === 'instructor' && c.data.instructorId === user.uid;
  if (!owner && !(allowAdmin && user.role === 'admin')) throw new HttpError(403, 'forbidden', 'You do not manage this course.');
  if (c.data.status === 'disabled' && !allowDisabled) throw new HttpError(403, 'course_disabled', 'This course has been disabled by an administrator.');
  return c;
}

export async function isEnrolled(uid, courseId) {
  return (await db().doc(`enrollments/${uid}_${courseId}`).get()).exists;
}

/** Owner instructor, admin, or enrolled student. */
export async function requireCourseMember(courseId, user) {
  const c = await getCourse(courseId);
  if (user.role === 'admin') return { ...c, member: 'admin' };
  if (user.role === 'instructor') {
    if (c.data.instructorId !== user.uid) throw new HttpError(403, 'forbidden', 'You do not manage this course.');
    return { ...c, member: 'owner' };
  }
  if (!(await isEnrolled(user.uid, courseId))) throw new HttpError(403, 'not_enrolled', 'You are not enrolled in this course.');
  return { ...c, member: 'student' };
}

export async function getUserDoc(uid) {
  const s = await db().doc(`users/${uid}`).get();
  return s.exists ? s.data() : null;
}

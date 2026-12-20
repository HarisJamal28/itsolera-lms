# ITSolera LMS: Firestore data model (v1, Phase 1)

Browsers only **read** Firestore. Every write goes through the Express backend (Admin SDK).
Every doc also has `createdAt` / `updatedAt`. File fields are always `{ path, url?, contentType, size, name }`, never base64.
Role truth = Firebase custom claim `role` (`student` | `instructor` | `admin`). `users/{uid}.role` is a display mirror only.

## Collections

| Path | Doc ID | Fields (besides timestamps) |
|---|---|---|
| `users/{uid}` | uid | displayName, email, role (mirror), status (active/disabled/invited), phone, whatsapp, city, address, qualification, bio, avatar, claimsUpdatedAt, unreadCount, instructor stats {courses, students, ratingAvg} |
| `users/{uid}/notifications/{id}` | auto | type, title, body, link, read |
| `categories/{slug}` | slug | name, order |
| `settings/public` | fixed | siteName, description, contactEmail, contactPhone, address, copyright, social{}, registrationMode (open/closed), logo |
| `settings/payment` | fixed | bankName, accountTitle, accountNumber/IBAN, branch, instructions, invoiceDueDays, currency (PKR), certificateSignatory{name,title} |
| `announcements/{id}` | auto | title, body, audience (all/students/instructors), pinned, authorId |
| `courses/{courseId}` | auto | instructorId, instructorName, instructorAvatar, title, titleLower, description, level, categoryId, language, duration, price, discountPrice, thumbnail, status (pending/accepted/rejected/disabled), rejectionReason, featured (admin only), lectureCount, enrollmentCount, ratingSum, ratingCount, ratingAvg |
| `courses/{id}/content/curriculum` | fixed | sections[{id,title,order,lectures[{id,title,order,provider,videoId,minutes,preview}]}] |
| `courses/{id}/quizzes/{quizId}` | auto | instructorId, title, description, timeLimitMin, maxAttempts, passPercent, required, published, questions[{id,text,options[]}]  **(no answers)** |
| `courses/{id}/assignments/{aid}` | auto | instructorId, kind (assignment/project), title, description, dueAt, maxPoints, required, allowLate, attachment, published |
| `courses/{id}/sessions/{sid}` | auto | instructorId, title, startsAt, durationMin, link, notes, status (scheduled/cancelled) |
| `courses/{id}/posts/{pid}` | auto | authorId, authorName, authorRole, body, replyCount, status (visible/removed), pinned, reportCount |
| `courses/{id}/posts/{pid}/replies/{rid}` | auto | authorId, authorName, authorRole, body, status |
| `enrollments/{uid}_{courseId}` | deterministic | userId, courseId, courseTitle, instructorId, studentName, invoiceId, enrolledAt, status (active/completed), progress{percent, lecturesDone, updatedAt}, completedAt, certificateId |
| `progress/{uid}_{courseId}` | deterministic | userId, courseId, instructorId, completedLectures[], lastLectureId |
| `results/{uid}_{courseId}` | deterministic | userId, courseId, instructorId, quizzes{quizId:{best,attempts,passed}}, assignments{id:{grade,max}}, overallPercent |
| `quizKeys/{quizId}` | quizId | answers{questionId: optionIndex}, explanations  **(no client access at all)** |
| `quizAttempts/{id}` | auto | userId, courseId, quizId, instructorId, attemptNo, startedAt, submittedAt, answers, score, percent, passed |
| `submissions/{assignmentId}_{uid}` | deterministic | userId, courseId, instructorId, assignmentId, studentName, file, note, version, submittedAt, status (submitted/graded), grade, feedback, gradedAt |
| `invoices/{id}` | auto | invoiceNumber, userId, studentName, items[{courseId,title,price,instructorId}], amount (server-computed), currency, status (pending/paid/cancelled/expired), dueDate, paidAt, paidBy, method, proof |
| `counters/invoices` | fixed | next (server only) |
| `reviews/{courseId}_{uid}` | deterministic | courseId, userId, studentName, rating, comment, hidden |
| `reports/{id}` | auto | courseId, instructorId, postId, replyId?, reporterId, reason, status |
| `certificates/{certId}` | certId | userId, courseId, studentName, courseTitle, issuedAt, revoked, file |
| `certificateVerifications/{certId}` | certId | studentName, courseTitle, issuedAt, revoked  (public `get`, no `list`) |
| `fileCleanup/{id}` | auto | bucket, path, attempts (server only: failed Supabase deletes) |

## Changes from the Phase 0 plan
1. `quizzes`, `assignments`, `sessions` moved **under** `courses/{id}/...`: the enrollment check then uses the path (reliable in list queries) instead of a field.
2. `settings` split into `public` (readable before login) and `payment` (members only).
3. `announcements` added (replaces the fake admin Notice Board).
4. `progress` / `results` / `submissions` / `quizAttempts` carry `userId`, `courseId`, `instructorId`.
5. A signed-in user with **no** role claim may read only their own `users/{uid}` doc (so the app can notice the claim arriving).

## Query conventions (rules are not filters)
A query that could return a doc the user may not read is denied outright. Always include the filter.

| Screen | Query |
|---|---|
| Catalog | `courses` where `status=='accepted'` [+ `categoryId`] orderBy `createdAt desc`, limit 12, cursor |
| Title search | `courses` where `status=='accepted'`, `titleLower >= q`, `titleLower <= q+'\uf8ff'`, orderBy `titleLower` |
| Instructor: my courses | `courses` where `instructorId==uid` |
| Student: my courses | `enrollments` where `userId==uid` orderBy `enrolledAt desc` |
| Instructor: my students | `enrollments` where `instructorId==uid` [+ `courseId`] |
| Student: quizzes / assignments | `courses/{id}/quizzes` (or `assignments`) where `published==true` |
| Community (student) | `courses/{id}/posts` where `status=='visible'` orderBy `pinned desc, createdAt desc` |
| Community (instructor/admin) | `courses/{id}/posts` (no status filter) |
| Reviews | `reviews` where `courseId==X` and `hidden==false` |
| Student invoices | `invoices` where `userId==uid` |
| Admin invoices | `invoices` where `status==...` orderBy `createdAt desc` (earnings: `status=='paid'` + `paidAt` range) |
| Admin totals | `getCountFromServer` / `sum()` aggregation queries |

## Phase 2 additions (fields the backend maintains)
- `courses/{id}`: `quizIds[]` and `assessmentIds[]` = ids of PUBLISHED quizzes / assignments+projects (drive progress %); `lectureCount` derived from the curriculum; `reviewedBy`, `reviewedAt` on approval.
- `results/{uid}_{courseId}`: `quizzes{quizId:{best,attempts,passed,lastAt}}`, `assessments{assignmentId:{kind,submitted,graded,grade,max}}`, `overallPercent`.
- `users/{uid}.stats` (instructors): `courses` (live), `enrollments`, `ratingSum`, `ratingCount`. Admin "Top instructors" will need an index on `role` + `stats.enrollments` (added in Phase 7).
- `uploadQuotas/{uid}_{yyyymmdd}` (server only): `{uid, day, n, expiresAt}`, a per-user daily cap on signed upload URLs. Optional: add a Firestore TTL policy on `expiresAt` to auto-delete.
- `reports/{reporterId}_{postId}_{replyId|post}`: deterministic id = one report per person per item.
- `invoices.status` may also be `paid` immediately with `method:'free'` for 0-amount carts.
- Certificates are rendered on demand by the backend (`GET /api/certificates/:id/pdf`); `certificates.file` stays `null`. No storage involved.
- Route shape change: community, quiz, assignment and session routes include `courseId` in the path (they are course subcollections).

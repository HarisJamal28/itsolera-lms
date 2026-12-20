# API routes (generated from the live route registry)

Every request needs `Authorization: Bearer <Firebase ID token>` unless the access column says **public**.
Errors are always `{ "error": { "code", "message", "details?" } }`. Regenerate with `npm run docs:routes` (in server/).

| Method | Path | Who may call |
|---|---|---|
| GET | `/api/health` | public |
| POST | `/api/auth/register` | public |
| GET | `/api/me` | any signed-in role |
| PATCH | `/api/me` | any signed-in role |
| POST | `/api/me/avatar` | any signed-in role |
| DELETE | `/api/me/avatar` | any signed-in role |
| POST | `/api/notifications/read` | any signed-in role |
| POST | `/api/notifications/read-all` | any signed-in role |
| POST | `/api/uploads/sign` | any signed-in role |
| POST | `/api/files/url` | any signed-in role |
| POST | `/api/courses` | instructor |
| PATCH | `/api/courses/:courseId` | instructor |
| POST | `/api/courses/:courseId/submit` | instructor |
| PUT | `/api/courses/:courseId/curriculum` | instructor |
| DELETE | `/api/courses/:courseId` | instructor, admin |
| PATCH | `/api/admin/courses/:courseId/status` | admin |
| PATCH | `/api/admin/courses/:courseId/featured` | admin |
| POST | `/api/invoices` | student |
| POST | `/api/invoices/:invoiceId/proof` | student |
| POST | `/api/invoices/:invoiceId/cancel` | student |
| GET | `/api/admin/invoices` | admin |
| POST | `/api/admin/invoices/:invoiceId/mark-paid` | admin |
| POST | `/api/admin/invoices/:invoiceId/cancel` | admin |
| GET | `/api/admin/earnings` | admin |
| POST | `/api/progress/:courseId/lectures/:lectureId` | student |
| POST | `/api/courses/:courseId/quizzes` | instructor |
| PUT | `/api/courses/:courseId/quizzes/:quizId` | instructor |
| DELETE | `/api/courses/:courseId/quizzes/:quizId` | instructor |
| GET | `/api/courses/:courseId/quizzes/:quizId/key` | instructor |
| POST | `/api/courses/:courseId/quizzes/:quizId/attempts` | student |
| POST | `/api/courses/:courseId/quizzes/:quizId/attempts/:attemptId/submit` | student |
| POST | `/api/courses/:courseId/assignments` | instructor |
| PATCH | `/api/courses/:courseId/assignments/:assignmentId` | instructor |
| DELETE | `/api/courses/:courseId/assignments/:assignmentId` | instructor |
| PUT | `/api/courses/:courseId/assignments/:assignmentId/submission` | student |
| POST | `/api/submissions/:submissionId/grade` | instructor |
| POST | `/api/courses/:courseId/sessions` | instructor |
| PATCH | `/api/courses/:courseId/sessions/:sessionId` | instructor |
| DELETE | `/api/courses/:courseId/sessions/:sessionId` | instructor |
| POST | `/api/courses/:courseId/posts` | student, instructor, admin |
| POST | `/api/courses/:courseId/posts/:postId/replies` | student, instructor, admin |
| POST | `/api/courses/:courseId/posts/:postId/report` | student, instructor, admin |
| DELETE | `/api/courses/:courseId/posts/:postId` | student, instructor, admin |
| DELETE | `/api/courses/:courseId/posts/:postId/replies/:replyId` | student, instructor, admin |
| POST | `/api/courses/:courseId/posts/:postId/pin` | instructor, admin |
| PATCH | `/api/reports/:reportId` | instructor, admin |
| GET | `/api/courses/:courseId/certificate/eligibility` | student |
| POST | `/api/courses/:courseId/certificate` | student |
| GET | `/api/certificates/:certId/pdf` | student, instructor, admin |
| PATCH | `/api/admin/certificates/:certId` | admin |
| POST | `/api/courses/:courseId/reviews` | student |
| PATCH | `/api/admin/reviews/:reviewId` | admin |
| POST | `/api/admin/instructors` | admin |
| POST | `/api/admin/users/:uid/reset-link` | admin |
| PATCH | `/api/admin/users/:uid` | admin |
| DELETE | `/api/admin/users/:uid` | admin |
| PATCH | `/api/admin/users/:uid/role` | admin |
| PUT | `/api/admin/settings` | admin |
| POST | `/api/admin/settings/logo` | admin |
| POST | `/api/admin/categories` | admin |
| PATCH | `/api/admin/categories/:slug` | admin |
| DELETE | `/api/admin/categories/:slug` | admin |

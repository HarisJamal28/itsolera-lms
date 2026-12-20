# PROGRESS

## Phases
| Phase | Status |
|---|---|
| 0 Plan + completion table | DONE |
| 1 Setup + data layer (Firebase, rules, Supabase buckets, keepalive) | DONE (verified by you: 107/107 rules tests, SQL checks, keepalive green) |
| 2 Backend (Express on Vercel) | CODE DONE, your deploy + smoke test pending |
| 3 Frontend foundation | next |
| 4 Student core (+ admin invoices/approvals screens pulled forward) | |
| 5 Student completions | |
| 6 Instructor side | |
| 7 Admin side | |
| 8 Hardening, QA, deployment | |

## Phase 2 files (server/)
- api/index.js (Vercel entry, default-exports the Express app), vercel.json, package.json, package-lock.json
- src/app.js, src/dev.js, src/config/env.js
- src/lib/{define,errors,firebase,ids,rules,serialize,storage,uploadPolicy,video}.js
- src/middleware/{auth,role,validate,rateLimit,error}.js
- src/services/{access,certificatePdf,enrollment,files,notifications,progress,quota}.js
- src/routes/{health,auth,me,uploads,courses,invoices,learning,assignments,community,certificates,reviews,admin}.js  (62 routes, see docs/api-routes.md)
- src/schemas/common.js, assets/logo.png (cropped, for certificates)
- scripts/{create-admin,seed-reference,get-token,smoke,find-orphans,gen-route-docs}
- tests/{security,logic}.test.js (28 tests, all passing in my sandbox)
- docs/api-routes.md (generated), docs/data-model.md (updated)

## Env vars (names only)
- server (Vercel): ALLOWED_ORIGINS, PUBLIC_SITE_URL, FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SECRET_KEY
- server (local only, scripts): FIREBASE_WEB_API_KEY, API_BASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD
- client: VITE_API_BASE_URL, VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID, VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY
- GitHub secrets: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY

## Decisions in force
All 13 Phase 0 defaults. Plus (Phase 2): every request is token-revocation-checked; certificates are generated on demand as PDF
(no storage); free (0-amount) carts enrol immediately; graded work cannot be resubmitted; a price/title edit on a live course sends it back to Pending.

## Known issues / not verified
- The Firestore-touching flows (transactions, queries, indexes) were NOT run in my sandbox (no emulator, no credentials). The 28 tests cover the auth/role gate on all 62 routes, validation, CORS, and all pure business rules. `npm run smoke` is the real end-to-end check against your project: please run it and send me any failing step.
- Supabase `info()` / signed-upload calls untested against your live project until the smoke test's upload steps run.
- Rate limiting is best-effort per serverless instance; add a Vercel Firewall rate-limit rule (steps in the Phase 2 message).
- Names in certificate PDFs: Latin-1 only. Other scripts (e.g. Urdu) print as "?" (standard PDF fonts). Embedding a Unicode font is a possible later upgrade.
- Denormalised copies (studentName on submissions/reports, instructorName on old posts) are not back-filled when a profile name changes; courses and enrollments are.
- Admin "Top instructors" needs one more composite index (Phase 7).

## Next step
Phase 3: Vite + React 18 + HashRouter, Firebase client, token refresh/claims listener, role guards, layouts, login/register, SafeImage/FileLink/FileUploader with fallbacks.

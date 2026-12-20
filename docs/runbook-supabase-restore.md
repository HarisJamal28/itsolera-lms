# Runbook: Supabase project paused

**What you will notice:** images and documents fail to load or upload ("file unavailable, try again").
Login, courses, enrollments, quizzes, grades and invoices keep working (they live in Firebase).

## Restore
1. supabase.com/dashboard -> open the project. A "Project paused" banner shows.
2. Click **Restore project**. It takes a few minutes. Stored files are kept.
3. When the project shows as healthy, GitHub -> Actions -> "Supabase keepalive" -> **Run workflow** and confirm it goes green.
4. Open the app and load a course thumbnail to confirm images are back.

## If there is no Restore button
Free projects can only be restored within a limited window after pausing (check the banner for the current rule).
After that you must download the backup from the dashboard and create a new project, then re-run
`supabase/sql/001_buckets.sql` and `002_keepalive.sql`, update `SUPABASE_URL` / keys in Vercel and GitHub secrets.
File *records* in Firestore remain; only the file bytes are affected.

## Prevent it
- The keepalive workflow runs every 2 days. GitHub **disables scheduled workflows after 60 days without
  repository activity** on public repos: if you stop committing, re-enable it from the Actions tab (or push any commit).
- Check Actions occasionally for red runs.

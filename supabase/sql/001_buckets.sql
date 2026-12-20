-- ITSolera LMS: Storage buckets
-- Run once in Supabase Dashboard -> SQL Editor. Safe to re-run (upsert).
--
-- public-media : course thumbnails, avatars, site logo. Anyone with the URL can VIEW.
--                Uploads/deletes happen only through backend-signed URLs.
-- private-docs : submissions, assignment attachments, challan proofs, certificates.
--                Never public. Served only via short-lived signed URLs from the backend.
--
-- file_size_limit and allowed_mime_types are enforced by Supabase Storage itself,
-- so they hold even if a browser lies about the file. The backend applies tighter
-- per-purpose limits (documents 5 MB, project zip 10 MB, images far smaller).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('public-media', 'public-media', true,  524288,
     array['image/jpeg', 'image/png', 'image/webp']),
  ('private-docs', 'private-docs', false, 10485760,
     array['application/pdf', 'image/jpeg', 'image/png', 'image/webp',
           'application/zip', 'application/x-zip-compressed'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

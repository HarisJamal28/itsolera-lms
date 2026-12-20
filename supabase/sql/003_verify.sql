-- ITSolera LMS: read-only checks. Run each statement and compare with the expected result.

-- 1) Buckets exist with the right limits. Expect 2 rows:
--    private-docs | false | 10485760 | {pdf,jpeg,png,webp,zip,x-zip-compressed}
--    public-media | true  |   524288 | {jpeg,png,webp}
select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id in ('public-media', 'private-docs')
order by id;

-- 2) No storage policies = browsers (anon/authenticated) cannot upload, list or delete. Expect 0 rows.
select policyname, cmd, roles
from pg_policies
where schemaname = 'storage' and tablename in ('objects', 'buckets');

-- 3) keepalive table has RLS ON. Expect: true
select relrowsecurity from pg_class where oid = 'public.keepalive'::regclass;

-- 4) ...and no policies on it. Expect 0 rows.
select policyname from pg_policies where schemaname = 'public' and tablename = 'keepalive';

-- 5) The ping works. Expect a timestamp; run twice and see pings go 1 -> 2.
select public.keepalive_ping();
select * from public.keepalive;

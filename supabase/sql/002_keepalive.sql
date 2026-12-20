-- ITSolera LMS: keepalive (prevents the free project from pausing after ~1 week idle)
-- Run once in Supabase Dashboard -> SQL Editor. Safe to re-run.
--
-- Design: one row, RLS on, NO table policies (the anon key cannot read or write the table).
-- The only door is the function keepalive_ping(), which does a real write (upsert) and a
-- real read (RETURNING) and hands back the timestamp. A GitHub Action calls it every 2 days.

create table if not exists public.keepalive (
  id        integer primary key check (id = 1),
  last_ping timestamptz not null default now(),
  pings     bigint      not null default 0
);

alter table public.keepalive enable row level security;
-- (intentionally no policies)

create or replace function public.keepalive_ping()
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  t timestamptz;
begin
  insert into public.keepalive as k (id, last_ping, pings)
  values (1, now(), 1)
  on conflict (id) do update
    set last_ping = now(),
        pings     = k.pings + 1
  returning k.last_ping into t;
  return t;
end;
$$;

revoke all on function public.keepalive_ping() from public;
grant execute on function public.keepalive_ping() to anon, authenticated;

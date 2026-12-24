-- Publish three tables to Supabase Realtime so the bots wake on new work.
--
-- The bots poll the database for queued chat notifications, signed passkey
-- approvals and queued Pay API payouts. Polling fast enough to feel instant
-- costs a request every few seconds whether or not anything is waiting. With
-- these tables in the supabase_realtime publication, the WhatsApp, Telegram
-- and Discord processes subscribe to their inserts and updates and run their
-- existing loop at once; the loops then poll only every 60 seconds as a safety
-- net. A change event only wakes a loop: nothing in the event is used, and
-- every claim and compare-and-set is the same as before.
--
--   public.notifications      outbox rows for each chat channel
--   public.custody_approvals  passkey approvals (signed ones are sent)
--   public.api_transactions   Pay API payouts waiting to be taken
--
-- Who can receive these events: Realtime applies row level security to every
-- subscriber. All three tables have RLS enabled with no policies, so only the
-- service role (the bots) receives them; a browser key receives nothing. The
-- post-condition below refuses to finish if RLS is off on any of them.
--
-- Order: apply this BEFORE deploying the code that subscribes. The current
-- code does not subscribe, so it is unaffected; the new code still works
-- without it (the 60-second polls carry on), only slower.
--
-- Apply by hand in the Supabase SQL editor, dev first. Safe to run twice. Ends
-- with a post-condition block that raises if anything is missing.

begin;

do $$
declare
  t text;
begin
  -- Supabase creates this publication for every project. Its absence means
  -- this is not the expected database: stop rather than create one.
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'publication supabase_realtime does not exist';
  end if;
  foreach t in array array['notifications', 'custody_approvals', 'api_transactions'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Post-condition: all three published, and RLS still on for each.
do $$
declare
  t text;
begin
  foreach t in array array['notifications', 'custody_approvals', 'api_transactions'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      raise exception 'post-condition: public.% is not in supabase_realtime', t;
    end if;
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and c.relrowsecurity
    ) then
      raise exception 'post-condition: row level security is off on public.%', t;
    end if;
  end loop;
end $$;

commit;

-- Verification, to run on its own after applying (read-only). Expect three
-- rows, each with published = true, rls_enabled = true and policies = 0:
--
-- select c.relname as table_name,
--        exists (
--          select 1 from pg_publication_tables p
--          where p.pubname = 'supabase_realtime' and p.schemaname = 'public' and p.tablename = c.relname
--        ) as published,
--        c.relrowsecurity as rls_enabled,
--        (select count(*) from pg_policies pol where pol.schemaname = 'public' and pol.tablename = c.relname) as policies
-- from pg_class c
-- join pg_namespace n on n.oid = c.relnamespace
-- where n.nspname = 'public'
--   and c.relname in ('notifications', 'custody_approvals', 'api_transactions')
-- order by c.relname;

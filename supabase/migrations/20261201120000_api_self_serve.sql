-- Flizy Pay API platforms an account creates for itself.
--
-- Any account with a verified email and a Flizy wallet creates its platform
-- from Account, Developers, accepting the Terms of service once; no approval
-- step. Flizy can still pause any platform (scripts/api-platform.mjs disable)
-- and stop every API payout (api_control.payouts_enabled, API_PAYOUTS_ENABLED).
--
--   api_platforms.created_by         'flizy'  approved with scripts/api-platform.mjs
--                                    'owner'  created by the account itself
--   api_platforms.terms_version      the Terms of service version accepted when
--                                    the platform was created; null for one
--                                    Flizy approved
--   api_platforms.terms_accepted_at  when it was accepted
--
-- Service role only, like every api_ table. Idempotent. A partial apply fails
-- the post-condition.

alter table public.api_platforms add column if not exists created_by text not null default 'flizy';
alter table public.api_platforms add column if not exists terms_version text;
alter table public.api_platforms add column if not exists terms_accepted_at timestamptz;

alter table public.api_platforms drop constraint if exists api_platforms_created_by_check;
alter table public.api_platforms
  add constraint api_platforms_created_by_check
  check (created_by in ('flizy', 'owner'));

-- A platform the account created itself always records the terms it accepted.
alter table public.api_platforms drop constraint if exists api_platforms_terms_check;
alter table public.api_platforms
  add constraint api_platforms_terms_check
  check (
    (terms_version is null or char_length(terms_version) between 1 and 40)
    and (created_by <> 'owner' or (terms_version is not null and terms_accepted_at is not null))
  );

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_platforms' and column_name = 'created_by'
  ) then
    raise exception 'api_platforms.created_by is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_platforms' and column_name = 'terms_version'
  ) then
    raise exception 'api_platforms.terms_version is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_platforms' and column_name = 'terms_accepted_at'
  ) then
    raise exception 'api_platforms.terms_accepted_at is missing';
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'api_platforms_created_by_check'
  ) then
    raise exception 'api_platforms_created_by_check is missing';
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'api_platforms_terms_check'
  ) then
    raise exception 'api_platforms_terms_check is missing';
  end if;
end;
$$;

-- Lowercase lookup columns for wallet addresses.
--
-- Wallet lookups matched accounts.agent_wallet_address and transfers.to_address
-- case-insensitively, which no index on those columns can serve, so every
-- lookup scanned the table. This adds a stored generated column holding the
-- lowercase address, with an index, and the code matches it exactly:
--   accounts.agent_wallet_lc  = lower(agent_wallet_address)
--   transfers.to_address_lc   = lower(to_address)
-- The stored addresses keep their casing, so nothing shown to anyone changes,
-- and the database keeps the lowercase copies in step on every write.
--
-- Adding a stored generated column rewrites the table under a lock. At the
-- time of writing that is a few hundred accounts and under two thousand
-- transfers, so the lock is brief.
--
-- Order: apply this BEFORE deploying the code that queries these columns. The
-- old code keeps working with it in place. The named checks below are what the
-- schema guard requires, so the bots refuse to start and the site build stops
-- if this has not been applied.
--
-- Apply by hand in the Supabase SQL editor, dev first. Safe to run twice. Ends
-- with a post-condition block that raises if anything is missing.

begin;

-- Two accounts on one wallet cannot be told apart by a lookup. Stop here with
-- a clear error rather than add columns over data that is already ambiguous.
do $$
declare
  shared integer;
begin
  select count(*) into shared
  from (
    select lower(agent_wallet_address)
    from public.accounts
    where agent_wallet_address is not null
    group by 1
    having count(*) > 1
  ) d;
  if shared > 0 then
    raise exception 'wallet lookup columns: % wallet address(es) belong to more than one account; resolve them before applying', shared;
  end if;
end $$;

alter table public.accounts
  add column if not exists agent_wallet_lc text
  generated always as (lower(agent_wallet_address)) stored;

create index if not exists accounts_agent_wallet_lc_idx
  on public.accounts (agent_wallet_lc)
  where agent_wallet_lc is not null;

alter table public.transfers
  add column if not exists to_address_lc text
  generated always as (lower(to_address)) stored;

create index if not exists transfers_to_address_lc_created_idx
  on public.transfers (to_address_lc, created_at desc);

-- Named checks. They always hold for a generated column; they exist so the
-- schema guard, which tracks constraints and not columns, requires this
-- migration before the code that uses these columns can start.
alter table public.accounts drop constraint if exists accounts_agent_wallet_lc_check;
alter table public.accounts
  add constraint accounts_agent_wallet_lc_check
  check (agent_wallet_lc is not distinct from lower(agent_wallet_address));

alter table public.transfers drop constraint if exists transfers_to_address_lc_check;
alter table public.transfers
  add constraint transfers_to_address_lc_check
  check (to_address_lc is not distinct from lower(to_address));

comment on column public.accounts.agent_wallet_lc is
  'lower(agent_wallet_address), generated. Wallet lookups match this exactly; display uses agent_wallet_address.';
comment on column public.transfers.to_address_lc is
  'lower(to_address), generated. Lookups by destination match this exactly; display uses to_address.';

-- Post-condition: a partial apply fails loudly instead of half-landing.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'accounts'
      and column_name = 'agent_wallet_lc' and is_generated = 'ALWAYS'
  ) then
    raise exception 'post-condition: accounts.agent_wallet_lc is missing or not generated';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'transfers'
      and column_name = 'to_address_lc' and is_generated = 'ALWAYS'
  ) then
    raise exception 'post-condition: transfers.to_address_lc is missing or not generated';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'accounts_agent_wallet_lc_idx') then
    raise exception 'post-condition: index accounts_agent_wallet_lc_idx is missing';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'transfers_to_address_lc_created_idx') then
    raise exception 'post-condition: index transfers_to_address_lc_created_idx is missing';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'accounts_agent_wallet_lc_check' and conrelid = 'public.accounts'::regclass
  ) then
    raise exception 'post-condition: constraint accounts_agent_wallet_lc_check is missing';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'transfers_to_address_lc_check' and conrelid = 'public.transfers'::regclass
  ) then
    raise exception 'post-condition: constraint transfers_to_address_lc_check is missing';
  end if;
  if exists (select 1 from public.accounts where agent_wallet_lc is distinct from lower(agent_wallet_address)) then
    raise exception 'post-condition: accounts.agent_wallet_lc does not match lower(agent_wallet_address)';
  end if;
  if exists (select 1 from public.transfers where to_address_lc is distinct from lower(to_address)) then
    raise exception 'post-condition: transfers.to_address_lc does not match lower(to_address)';
  end if;
end $$;

commit;

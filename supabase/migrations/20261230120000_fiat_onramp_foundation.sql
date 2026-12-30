-- Fiat on-ramp: records only, dormant.
--
-- A provider (Transak, Crossmint, MoonPay or another) takes the card or bank
-- payment and delivers crypto on-chain straight to the account's own Flizy
-- wallet. Flizy never holds the funds: there are no balance accounts here and
-- no withdrawals. These tables keep what happened, for support, reconciliation
-- and refunds:
--
--   fiat_provider_configs        one row per provider, no credentials
--   fiat_payment_methods         what a provider offers, by country and asset
--   fiat_fee_configs             Flizy fee tiers (every default is 0)
--   fiat_transaction_limits      per-country or per-account limits
--   fiat_onramp_quotes           a provider quote and when it expires
--   fiat_onramp_orders           one order and its lifecycle state
--   fiat_order_events            every state change of an order (append-only)
--   fiat_provider_events         verified provider webhooks (append-only)
--   fiat_compliance_checks       provider check results and references only
--   fiat_reconciliation_records  the on-chain delivery matched to the order
--   fiat_refund_records          refunds, chargebacks and reversals
--
-- The database enforces the rules that matter whatever the code does:
--   * an order's amounts, fees, account, provider and delivery address never
--     change once written; corrections are new refund or event rows;
--   * an order's state only moves along the allowed lifecycle;
--   * an order delivers only to the account's own Flizy wallet;
--   * event and webhook rows are never edited or deleted;
--   * fiat amounts are whole minor units (bigint); crypto amounts are base
--     units (numeric(78,0)) with their decimals stated, never floats.
--
-- Every table has row level security on and no policies, and anon and
-- authenticated hold no privileges: only the server (service role) reads or
-- writes them. The module is off and nothing the site or the bots run today
-- touches these tables, so applying this changes nothing users see.
--
-- Rollback: first roll back 20261230130000_fiat_onramp_order_functions.sql,
-- whose functions use these tables; then dropping the tables and the
-- fiat_ functions below undoes this migration completely.
--
-- Apply by hand in the Supabase SQL editor, dev first. Safe to run twice. Ends
-- with a post-condition block that raises if anything is missing.

begin;

-- Providers ---------------------------------------------------------------

create table if not exists public.fiat_provider_configs (
  provider text primary key check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  environment text not null default 'sandbox' check (environment in ('sandbox', 'production')),
  enabled boolean not null default false,
  -- Countries, currencies, assets, networks and methods the provider states it supports.
  capabilities jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.fiat_payment_methods (
  id uuid primary key default gen_random_uuid(),
  provider text not null references public.fiat_provider_configs (provider),
  method text not null check (method in ('card_visa', 'card_mastercard', 'apple_pay', 'google_pay', 'bank_transfer', 'local')),
  country text not null check (country ~ '^[A-Z]{2}$'),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  asset text not null check (asset ~ '^[A-Za-z0-9]{1,16}$'),
  network text not null check (network ~ '^[a-z0-9_-]{1,40}$'),
  -- What the provider requires for this route; Flizy never decides an exemption itself.
  verification text not null check (verification in ('provider_kyc', 'provider_simplified', 'unknown')),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, method, country, fiat_currency, asset, network)
);

-- Fees and limits ---------------------------------------------------------

create table if not exists public.fiat_fee_configs (
  id uuid primary key default gen_random_uuid(),
  -- Null applies to every provider.
  provider text references public.fiat_provider_configs (provider),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  min_minor bigint not null default 0 check (min_minor >= 0),
  max_minor bigint check (max_minor is null or max_minor > min_minor),
  flizy_fee_bps integer not null default 0 check (flizy_fee_bps between 0 and 10000),
  flizy_fee_fixed_minor bigint not null default 0 check (flizy_fee_fixed_minor >= 0),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.fiat_transaction_limits (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('country', 'account')),
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  account_id uuid references public.accounts (id) on delete cascade,
  period text not null check (period in ('per_order', 'rolling_24h', 'rolling_30d')),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  max_minor bigint not null check (max_minor > 0),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Not fiat_transaction_limits_scope_check: Postgres already gives that name to
  -- the check on the scope column above, and a second one fails the whole script.
  constraint fiat_transaction_limits_scope_shape_check check (
    (scope = 'country' and country is not null and account_id is null)
    or (scope = 'account' and account_id is not null)
  )
);

-- Quotes and orders -------------------------------------------------------

create table if not exists public.fiat_onramp_quotes (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete restrict,
  provider text not null references public.fiat_provider_configs (provider),
  provider_quote_id text check (provider_quote_id is null or char_length(provider_quote_id) between 1 and 200),
  payment_method text not null,
  country text not null check (country ~ '^[A-Z]{2}$'),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  fiat_amount_minor bigint not null check (fiat_amount_minor > 0),
  asset text not null check (asset ~ '^[A-Za-z0-9]{1,16}$'),
  network text not null check (network ~ '^[a-z0-9_-]{1,40}$'),
  crypto_amount_base numeric(78, 0) not null check (crypto_amount_base >= 0),
  crypto_decimals smallint not null check (crypto_decimals between 0 and 36),
  -- Every charge on its own line, so the user sees each before confirming.
  provider_fee_minor bigint not null default 0 check (provider_fee_minor >= 0),
  provider_spread_minor bigint not null default 0 check (provider_spread_minor >= 0),
  flizy_fee_minor bigint not null default 0 check (flizy_fee_minor >= 0),
  network_fee_minor bigint not null default 0 check (network_fee_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_minor bigint not null check (total_minor > 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (provider, provider_quote_id)
);

create table if not exists public.fiat_onramp_orders (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete restrict,
  quote_id uuid references public.fiat_onramp_quotes (id) on delete restrict,
  provider text not null references public.fiat_provider_configs (provider),
  provider_order_id text check (provider_order_id is null or char_length(provider_order_id) between 1 and 200),
  -- One order per key per account: a retried request cannot create a second order.
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 200),
  state text not null default 'created' check (state in (
    'created', 'quoted', 'eligibility_checked', 'payment_pending', 'payment_authorised',
    'settlement_pending', 'delivered_reconciled', 'available',
    'failed', 'cancelled', 'expired', 'refunded', 'partially_refunded', 'disputed', 'under_review'
  )),
  -- Always the account's own Flizy wallet (fiat_onramp_orders_destination below).
  destination_address text not null check (destination_address ~ '^0x[0-9a-fA-F]{40}$'),
  payment_method text not null,
  country text not null check (country ~ '^[A-Z]{2}$'),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  fiat_amount_minor bigint not null check (fiat_amount_minor > 0),
  asset text not null check (asset ~ '^[A-Za-z0-9]{1,16}$'),
  network text not null check (network ~ '^[a-z0-9_-]{1,40}$'),
  crypto_amount_base numeric(78, 0) not null check (crypto_amount_base >= 0),
  crypto_decimals smallint not null check (crypto_decimals between 0 and 36),
  provider_fee_minor bigint not null default 0 check (provider_fee_minor >= 0),
  provider_spread_minor bigint not null default 0 check (provider_spread_minor >= 0),
  flizy_fee_minor bigint not null default 0 check (flizy_fee_minor >= 0),
  network_fee_minor bigint not null default 0 check (network_fee_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_minor bigint not null check (total_minor > 0),
  -- What actually arrived on chain, written once by reconciliation.
  delivered_amount_base numeric(78, 0) check (delivered_amount_base is null or delivered_amount_base >= 0),
  delivery_tx_hash text check (delivery_tx_hash is null or delivery_tx_hash ~ '^0x[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_order_id),
  unique (account_id, idempotency_key)
);

create index if not exists fiat_onramp_orders_account_created_idx on public.fiat_onramp_orders (account_id, created_at desc);
create index if not exists fiat_onramp_orders_state_idx on public.fiat_onramp_orders (state, updated_at);

-- Events, webhooks, checks, reconciliation, refunds ------------------------

create table if not exists public.fiat_order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.fiat_onramp_orders (id) on delete restrict,
  from_state text,
  to_state text not null,
  actor text not null check (actor in ('system', 'provider', 'admin')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists fiat_order_events_order_idx on public.fiat_order_events (order_id, id);

create table if not exists public.fiat_provider_events (
  id bigint generated always as identity primary key,
  provider text not null references public.fiat_provider_configs (provider),
  -- The provider's own event id: a webhook delivered twice lands once.
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  order_id uuid references public.fiat_onramp_orders (id) on delete restrict,
  event_type text not null check (char_length(event_type) between 1 and 100),
  -- Only a payload whose signature was verified is stored.
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, provider_event_id)
);

create table if not exists public.fiat_compliance_checks (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete restrict,
  order_id uuid references public.fiat_onramp_orders (id) on delete restrict,
  provider text not null references public.fiat_provider_configs (provider),
  check_type text not null check (check_type in ('kyc', 'country', 'sanctions', 'limits', 'risk')),
  result text not null check (result in ('passed', 'failed', 'required', 'pending')),
  -- The provider's reference only: no identity documents are stored by Flizy.
  provider_reference text check (provider_reference is null or char_length(provider_reference) between 1 and 200),
  created_at timestamptz not null default now()
);

create table if not exists public.fiat_reconciliation_records (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.fiat_onramp_orders (id) on delete restrict,
  network text not null check (network ~ '^[a-z0-9_-]{1,40}$'),
  tx_hash text not null check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  token_contract text check (token_contract is null or token_contract ~ '^0x[0-9a-fA-F]{40}$'),
  recipient text not null check (recipient ~ '^0x[0-9a-fA-F]{40}$'),
  expected_amount_base numeric(78, 0) not null check (expected_amount_base >= 0),
  observed_amount_base numeric(78, 0) check (observed_amount_base is null or observed_amount_base >= 0),
  -- Each check of the chain is its own row: a mismatch or a delivery not yet
  -- found is kept, and a later check that matches is added beside it.
  result text not null check (result in ('matched', 'mismatch', 'not_found')),
  observed_at timestamptz not null default now()
);

-- One delivery transaction matches one order, once.
create unique index if not exists fiat_reconciliation_records_matched_tx_idx
  on public.fiat_reconciliation_records (tx_hash) where result = 'matched';
create index if not exists fiat_reconciliation_records_order_idx
  on public.fiat_reconciliation_records (order_id, observed_at);

create table if not exists public.fiat_refund_records (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.fiat_onramp_orders (id) on delete restrict,
  provider text not null references public.fiat_provider_configs (provider),
  provider_refund_id text check (provider_refund_id is null or char_length(provider_refund_id) between 1 and 200),
  kind text not null check (kind in ('refund', 'partial_refund', 'chargeback', 'reversal')),
  fiat_currency text not null check (fiat_currency ~ '^[A-Z]{3}$'),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'requested' check (status in ('requested', 'pending', 'completed', 'failed', 'rejected')),
  reason text check (reason is null or char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_refund_id)
);

-- Rules the database enforces ---------------------------------------------

-- Allowed lifecycle moves. Anything else is refused, whoever writes it.
create or replace function public.fiat_onramp_transition_allowed(from_state text, to_state text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case from_state
    when 'created' then to_state in ('quoted', 'failed', 'cancelled', 'expired')
    when 'quoted' then to_state in ('eligibility_checked', 'failed', 'cancelled', 'expired')
    when 'eligibility_checked' then to_state in ('payment_pending', 'under_review', 'failed', 'cancelled', 'expired')
    when 'payment_pending' then to_state in ('payment_authorised', 'failed', 'cancelled', 'expired')
    when 'payment_authorised' then to_state in ('settlement_pending', 'under_review', 'disputed', 'refunded', 'failed')
    when 'settlement_pending' then to_state in ('delivered_reconciled', 'under_review', 'disputed', 'refunded', 'failed')
    when 'delivered_reconciled' then to_state in ('available', 'under_review', 'disputed', 'refunded', 'partially_refunded')
    when 'available' then to_state in ('disputed', 'refunded', 'partially_refunded')
    when 'under_review' then to_state in ('payment_authorised', 'settlement_pending', 'delivered_reconciled', 'available', 'refunded', 'failed')
    when 'disputed' then to_state in ('available', 'refunded', 'partially_refunded', 'under_review')
    when 'partially_refunded' then to_state in ('refunded', 'disputed')
    else false
  end;
$$;

-- An order's money facts never change, and its state only moves forward.
create or replace function public.fiat_onramp_orders_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'fiat_onramp_orders rows are never deleted';
  end if;
  if new.account_id is distinct from old.account_id
    or new.quote_id is distinct from old.quote_id
    or new.provider is distinct from old.provider
    or new.idempotency_key is distinct from old.idempotency_key
    or new.destination_address is distinct from old.destination_address
    or new.payment_method is distinct from old.payment_method
    or new.country is distinct from old.country
    or new.fiat_currency is distinct from old.fiat_currency
    or new.fiat_amount_minor is distinct from old.fiat_amount_minor
    or new.asset is distinct from old.asset
    or new.network is distinct from old.network
    or new.crypto_amount_base is distinct from old.crypto_amount_base
    or new.crypto_decimals is distinct from old.crypto_decimals
    or new.provider_fee_minor is distinct from old.provider_fee_minor
    or new.provider_spread_minor is distinct from old.provider_spread_minor
    or new.flizy_fee_minor is distinct from old.flizy_fee_minor
    or new.network_fee_minor is distinct from old.network_fee_minor
    or new.tax_minor is distinct from old.tax_minor
    or new.total_minor is distinct from old.total_minor
    or new.created_at is distinct from old.created_at then
    raise exception 'fiat_onramp_orders amounts, fees and parties never change; record a refund or event instead';
  end if;
  -- Written once each.
  if old.provider_order_id is not null and new.provider_order_id is distinct from old.provider_order_id then
    raise exception 'fiat_onramp_orders.provider_order_id is set once';
  end if;
  if old.delivered_amount_base is not null and new.delivered_amount_base is distinct from old.delivered_amount_base then
    raise exception 'fiat_onramp_orders.delivered_amount_base is set once';
  end if;
  if old.delivery_tx_hash is not null and new.delivery_tx_hash is distinct from old.delivery_tx_hash then
    raise exception 'fiat_onramp_orders.delivery_tx_hash is set once';
  end if;
  if new.state is distinct from old.state
    and not public.fiat_onramp_transition_allowed(old.state, new.state) then
    raise exception 'fiat_onramp_orders: % -> % is not an allowed move', old.state, new.state;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Crypto goes to the account's own Flizy wallet and nowhere else.
create or replace function public.fiat_onramp_orders_destination()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  own text;
begin
  select a.agent_wallet_lc into own from public.accounts a where a.id = new.account_id;
  if own is null or lower(new.destination_address) <> own then
    raise exception 'fiat_onramp_orders.destination_address must be the account''s own Flizy wallet';
  end if;
  if new.state <> 'created' then
    raise exception 'a fiat_onramp_orders row starts in state created';
  end if;
  return new;
end;
$$;

-- Rows that record what happened are never edited or deleted. It names no
-- column, so it works on any table it guards.
create or replace function public.fiat_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% rows are append-only', tg_table_name;
end;
$$;

-- A webhook row may be marked processed once; nothing else about it changes,
-- and it is never deleted. Its own function: the columns it reads exist only
-- on fiat_provider_events.
create or replace function public.fiat_provider_events_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and old.processed_at is null and new.processed_at is not null
    and new.provider is not distinct from old.provider
    and new.provider_event_id is not distinct from old.provider_event_id
    and new.order_id is not distinct from old.order_id
    and new.event_type is not distinct from old.event_type
    and new.payload is not distinct from old.payload
    and new.received_at is not distinct from old.received_at then
    return new;
  end if;
  raise exception 'fiat_provider_events rows are append-only (processed_at is set once)';
end;
$$;

-- A refund's amount and parties never change; only its status moves.
create or replace function public.fiat_refund_records_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'fiat_refund_records rows are never deleted';
  end if;
  if new.order_id is distinct from old.order_id
    or new.provider is distinct from old.provider
    or new.kind is distinct from old.kind
    or new.fiat_currency is distinct from old.fiat_currency
    or new.amount_minor is distinct from old.amount_minor
    or new.created_at is distinct from old.created_at
    or (old.provider_refund_id is not null and new.provider_refund_id is distinct from old.provider_refund_id) then
    raise exception 'fiat_refund_records amounts and parties never change';
  end if;
  if old.status in ('completed', 'failed', 'rejected') and new.status is distinct from old.status then
    raise exception 'fiat_refund_records: a % refund is final', old.status;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists fiat_onramp_orders_guard on public.fiat_onramp_orders;
create trigger fiat_onramp_orders_guard
  before update or delete on public.fiat_onramp_orders
  for each row execute function public.fiat_onramp_orders_guard();

drop trigger if exists fiat_onramp_orders_destination on public.fiat_onramp_orders;
create trigger fiat_onramp_orders_destination
  before insert on public.fiat_onramp_orders
  for each row execute function public.fiat_onramp_orders_destination();

drop trigger if exists fiat_order_events_append_only on public.fiat_order_events;
create trigger fiat_order_events_append_only
  before update or delete on public.fiat_order_events
  for each row execute function public.fiat_append_only();

drop trigger if exists fiat_provider_events_append_only on public.fiat_provider_events;
create trigger fiat_provider_events_append_only
  before update or delete on public.fiat_provider_events
  for each row execute function public.fiat_provider_events_guard();

drop trigger if exists fiat_reconciliation_records_append_only on public.fiat_reconciliation_records;
create trigger fiat_reconciliation_records_append_only
  before update or delete on public.fiat_reconciliation_records
  for each row execute function public.fiat_append_only();

drop trigger if exists fiat_refund_records_guard on public.fiat_refund_records;
create trigger fiat_refund_records_guard
  before update or delete on public.fiat_refund_records
  for each row execute function public.fiat_refund_records_guard();

drop trigger if exists fiat_provider_configs_updated_at on public.fiat_provider_configs;
create trigger fiat_provider_configs_updated_at
  before update on public.fiat_provider_configs
  for each row execute function public.set_updated_at();

drop trigger if exists fiat_payment_methods_updated_at on public.fiat_payment_methods;
create trigger fiat_payment_methods_updated_at
  before update on public.fiat_payment_methods
  for each row execute function public.set_updated_at();

drop trigger if exists fiat_fee_configs_updated_at on public.fiat_fee_configs;
create trigger fiat_fee_configs_updated_at
  before update on public.fiat_fee_configs
  for each row execute function public.set_updated_at();

drop trigger if exists fiat_transaction_limits_updated_at on public.fiat_transaction_limits;
create trigger fiat_transaction_limits_updated_at
  before update on public.fiat_transaction_limits
  for each row execute function public.set_updated_at();

-- Server only ---------------------------------------------------------------

alter table public.fiat_provider_configs enable row level security;
alter table public.fiat_payment_methods enable row level security;
alter table public.fiat_fee_configs enable row level security;
alter table public.fiat_transaction_limits enable row level security;
alter table public.fiat_onramp_quotes enable row level security;
alter table public.fiat_onramp_orders enable row level security;
alter table public.fiat_order_events enable row level security;
alter table public.fiat_provider_events enable row level security;
alter table public.fiat_compliance_checks enable row level security;
alter table public.fiat_reconciliation_records enable row level security;
alter table public.fiat_refund_records enable row level security;

revoke all on public.fiat_provider_configs from anon, authenticated;
revoke all on public.fiat_payment_methods from anon, authenticated;
revoke all on public.fiat_fee_configs from anon, authenticated;
revoke all on public.fiat_transaction_limits from anon, authenticated;
revoke all on public.fiat_onramp_quotes from anon, authenticated;
revoke all on public.fiat_onramp_orders from anon, authenticated;
revoke all on public.fiat_order_events from anon, authenticated;
revoke all on public.fiat_provider_events from anon, authenticated;
revoke all on public.fiat_compliance_checks from anon, authenticated;
revoke all on public.fiat_reconciliation_records from anon, authenticated;
revoke all on public.fiat_refund_records from anon, authenticated;

revoke all on function public.fiat_onramp_transition_allowed(text, text) from public;
revoke all on function public.fiat_onramp_orders_guard() from public;
revoke all on function public.fiat_onramp_orders_destination() from public;
revoke all on function public.fiat_append_only() from public;
revoke all on function public.fiat_provider_events_guard() from public;
revoke all on function public.fiat_refund_records_guard() from public;

-- Post-condition -----------------------------------------------------------

do $$
declare
  t text;
  tables text[] := array[
    'fiat_provider_configs', 'fiat_payment_methods', 'fiat_fee_configs', 'fiat_transaction_limits',
    'fiat_onramp_quotes', 'fiat_onramp_orders', 'fiat_order_events', 'fiat_provider_events',
    'fiat_compliance_checks', 'fiat_reconciliation_records', 'fiat_refund_records'
  ];
  trg text;
  triggers text[] := array[
    'fiat_onramp_orders_guard', 'fiat_onramp_orders_destination', 'fiat_order_events_append_only',
    'fiat_provider_events_append_only', 'fiat_reconciliation_records_append_only', 'fiat_refund_records_guard'
  ];
begin
  foreach t in array tables loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and c.relrowsecurity
    ) then
      raise exception 'post-condition: public.% is missing or has row level security off', t;
    end if;
    if exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t) then
      raise exception 'post-condition: public.% has a policy; these tables are server only', t;
    end if;
  end loop;
  foreach trg in array triggers loop
    if not exists (select 1 from pg_trigger where tgname = trg and not tgisinternal) then
      raise exception 'post-condition: trigger % is missing', trg;
    end if;
  end loop;
  if not exists (
    select 1 from pg_trigger tg join pg_proc p on p.oid = tg.tgfoid
    where tg.tgname = 'fiat_provider_events_append_only' and p.proname = 'fiat_provider_events_guard'
  ) then
    raise exception 'post-condition: fiat_provider_events must be guarded by fiat_provider_events_guard';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'fiat_transaction_limits_scope_shape_check'
      and conrelid = 'public.fiat_transaction_limits'::regclass
  ) then
    raise exception 'post-condition: fiat_transaction_limits_scope_shape_check is missing';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'fiat_fee_configs'
      and column_name in ('flizy_fee_bps', 'flizy_fee_fixed_minor')
      and column_default is distinct from '0'
  ) then
    raise exception 'post-condition: fiat_fee_configs fees must default to 0';
  end if;
  if not public.fiat_onramp_transition_allowed('settlement_pending', 'delivered_reconciled')
    or public.fiat_onramp_transition_allowed('payment_authorised', 'available')
    or public.fiat_onramp_transition_allowed('refunded', 'available') then
    raise exception 'post-condition: fiat_onramp_transition_allowed is wrong';
  end if;
end $$;

commit;

-- Verification, to run on its own after applying (read-only). Expect 11 rows,
-- every one with rls_enabled = true, policies = 0 and anon_can_select = false:
--
-- select c.relname as table_name,
--        c.relrowsecurity as rls_enabled,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
--        has_table_privilege('anon', c.oid, 'select') as anon_can_select
-- from pg_class c
-- join pg_namespace n on n.oid = c.relnamespace
-- where n.nspname = 'public' and c.relname like 'fiat\_%'
-- order by c.relname;

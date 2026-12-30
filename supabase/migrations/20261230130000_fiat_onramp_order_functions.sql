-- Fiat on-ramp: order functions (records only, server only).
--
-- Two decisions cannot be made safely from separate writes by the site, so
-- they are made here, each in one transaction:
--
--   fiat_onramp_create_order  creates an order from a stored quote. It takes a
--     per-account lock, so a burst of parallel requests is decided one at a
--     time: the same idempotency key returns the first order, and the rolling
--     24 hour and 30 day limits are checked against every order already made.
--     It writes the order and its first history row together.
--   fiat_onramp_move_order    moves an order from the state the caller saw to
--     the next one and writes the history row in the same transaction. If the
--     state has moved meanwhile it changes nothing and returns false.
--
-- fiat_onramp_recent_spend gives the totals the limits count, for the site's
-- own check before it asks a provider for anything.
--
-- What a limit counts: the fiat amount of every order of that currency made in
-- the window, except failed, cancelled and expired ones.
--
-- Expected refusals come back as a reason, never an exception: quote_not_found,
-- quote_expired, quote_used, provider_disabled, no_wallet,
-- idempotency_key_reused, over_per_order_limit, over_rolling_24h_limit,
-- over_rolling_30d_limit. Malformed arguments raise.
--
-- Executable by service_role only. Requires 20261230120000_fiat_onramp_foundation.sql.
-- Safe to run twice. Rollback: drop the three functions and the index below.

begin;

-- One order per quote.
create unique index if not exists fiat_onramp_orders_quote_once_idx
  on public.fiat_onramp_orders (quote_id) where quote_id is not null;

create or replace function public.fiat_onramp_recent_spend(
  p_account_id uuid,
  p_fiat_currency text
)
returns table (last_24h_minor bigint, last_30d_minor bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(sum(o.fiat_amount_minor) filter (where o.created_at > now() - interval '24 hours'), 0)::bigint,
    coalesce(sum(o.fiat_amount_minor), 0)::bigint
  from public.fiat_onramp_orders o
  where o.account_id = p_account_id
    and o.fiat_currency = p_fiat_currency
    and o.state not in ('failed', 'cancelled', 'expired')
    and o.created_at > now() - interval '30 days';
$$;

create or replace function public.fiat_onramp_create_order(
  p_account_id uuid,
  p_quote_id uuid,
  p_idempotency_key text
)
returns table (order_id uuid, created boolean, refusal text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  q public.fiat_onramp_quotes%rowtype;
  prior_id uuid;
  prior_quote uuid;
  wallet text;
  provider_on boolean;
  spent_24h bigint;
  spent_30d bigint;
  lim record;
  new_id uuid;
begin
  if p_account_id is null or p_quote_id is null or p_idempotency_key is null
    or p_idempotency_key !~ '^[A-Za-z0-9_-]{8,200}$' then
    raise exception 'fiat_onramp_create_order: bad arguments';
  end if;

  -- One decision at a time per account: parallel requests wait here, so each
  -- sees the orders the others made.
  perform pg_advisory_xact_lock(hashtextextended('fiat_onramp_order:' || p_account_id::text, 0));

  select o.id, o.quote_id into prior_id, prior_quote
  from public.fiat_onramp_orders o
  where o.account_id = p_account_id and o.idempotency_key = p_idempotency_key;
  if prior_id is not null then
    if prior_quote is distinct from p_quote_id then
      return query select null::uuid, false, 'idempotency_key_reused'::text;
    else
      return query select prior_id, false, null::text;
    end if;
    return;
  end if;

  select * into q from public.fiat_onramp_quotes fq where fq.id = p_quote_id and fq.account_id = p_account_id;
  if not found then
    return query select null::uuid, false, 'quote_not_found'::text;
    return;
  end if;
  -- The same margin the site applies: a quote with under 30 seconds left is stale.
  if q.expires_at - now() < interval '30 seconds' then
    return query select null::uuid, false, 'quote_expired'::text;
    return;
  end if;
  if exists (select 1 from public.fiat_onramp_orders o where o.quote_id = p_quote_id) then
    return query select null::uuid, false, 'quote_used'::text;
    return;
  end if;

  select pc.enabled into provider_on from public.fiat_provider_configs pc where pc.provider = q.provider;
  if provider_on is not true then
    return query select null::uuid, false, 'provider_disabled'::text;
    return;
  end if;

  select a.agent_wallet_address into wallet from public.accounts a where a.id = p_account_id;
  if wallet is null then
    return query select null::uuid, false, 'no_wallet'::text;
    return;
  end if;

  select s.last_24h_minor, s.last_30d_minor into spent_24h, spent_30d
  from public.fiat_onramp_recent_spend(p_account_id, q.fiat_currency) s;
  for lim in
    select l.period, l.max_minor
    from public.fiat_transaction_limits l
    where l.enabled
      and l.fiat_currency = q.fiat_currency
      and ((l.scope = 'country' and l.country = q.country) or (l.scope = 'account' and l.account_id = p_account_id))
    order by l.period
  loop
    if (lim.period = 'per_order' and q.fiat_amount_minor > lim.max_minor)
      or (lim.period = 'rolling_24h' and spent_24h + q.fiat_amount_minor > lim.max_minor)
      or (lim.period = 'rolling_30d' and spent_30d + q.fiat_amount_minor > lim.max_minor) then
      return query select null::uuid, false, ('over_' || lim.period || '_limit')::text;
      return;
    end if;
  end loop;

  insert into public.fiat_onramp_orders (
    account_id, quote_id, provider, idempotency_key, state, destination_address,
    payment_method, country, fiat_currency, fiat_amount_minor, asset, network,
    crypto_amount_base, crypto_decimals, provider_fee_minor, provider_spread_minor,
    flizy_fee_minor, network_fee_minor, tax_minor, total_minor
  ) values (
    p_account_id, q.id, q.provider, p_idempotency_key, 'created', wallet,
    q.payment_method, q.country, q.fiat_currency, q.fiat_amount_minor, q.asset, q.network,
    q.crypto_amount_base, q.crypto_decimals, q.provider_fee_minor, q.provider_spread_minor,
    q.flizy_fee_minor, q.network_fee_minor, q.tax_minor, q.total_minor
  )
  returning id into new_id;

  insert into public.fiat_order_events (order_id, from_state, to_state, actor)
  values (new_id, null, 'created', 'system');

  return query select new_id, true, null::text;
end;
$$;

create or replace function public.fiat_onramp_move_order(
  p_order_id uuid,
  p_from text,
  p_to text,
  p_actor text,
  p_detail jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_order_id is null or p_from is null or p_to is null
    or p_actor is null or p_actor not in ('system', 'provider', 'admin')
    or p_detail is null or jsonb_typeof(p_detail) <> 'object' or octet_length(p_detail::text) > 8192 then
    raise exception 'fiat_onramp_move_order: bad arguments';
  end if;
  -- Only from the state the caller saw. The order's own trigger refuses a
  -- move the lifecycle does not allow.
  update public.fiat_onramp_orders set state = p_to where id = p_order_id and state = p_from;
  if not found then
    return false;
  end if;
  insert into public.fiat_order_events (order_id, from_state, to_state, actor, detail)
  values (p_order_id, p_from, p_to, p_actor, p_detail);
  return true;
end;
$$;

revoke all on function public.fiat_onramp_recent_spend(uuid, text) from public, anon, authenticated;
revoke all on function public.fiat_onramp_create_order(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.fiat_onramp_move_order(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fiat_onramp_recent_spend(uuid, text) to service_role;
grant execute on function public.fiat_onramp_create_order(uuid, uuid, text) to service_role;
grant execute on function public.fiat_onramp_move_order(uuid, text, text, text, jsonb) to service_role;

-- Post-condition -----------------------------------------------------------

do $$
declare
  fn text;
  fns text[] := array[
    'public.fiat_onramp_recent_spend(uuid, text)',
    'public.fiat_onramp_create_order(uuid, uuid, text)',
    'public.fiat_onramp_move_order(uuid, text, text, text, jsonb)'
  ];
begin
  foreach fn in array fns loop
    if to_regprocedure(fn) is null then
      raise exception 'post-condition: % is missing', fn;
    end if;
    if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
      raise exception 'post-condition: % must not be executable by anon or authenticated', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'post-condition: % must be executable by service_role', fn;
    end if;
  end loop;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'fiat_onramp_orders_quote_once_idx'
  ) then
    raise exception 'post-condition: fiat_onramp_orders_quote_once_idx is missing';
  end if;
end $$;

commit;

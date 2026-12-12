-- Merchant Mode slice 3: order requests, built on Flizy Pay API checkouts.
--
-- A merchant's order request is a checkout (api_transactions kind 'payment')
-- created from the app by an internal server call, never with an API key
-- (web/lib/merchantRequests.ts). It is paid, verified and recorded exactly
-- like any checkout (api_record_payment). What this adds:
--
--   api_platforms.created_by  'merchant': a platform made for Merchant Mode
--                             only. The Developers tab treats it as no
--                             platform until the owner accepts the API terms
--                             (web/lib/apiPlatforms.ts).
--   api_transactions.source   'api' (default, every existing row) or
--                             'merchant'. Merchant checkouts write no webhook
--                             events, and the API, the Developers tab and the
--                             traction stats leave them out.
--   description               what the order is, up to 140 characters,
--                             database only: never on chain.
--   public_token              the share link's id: 128 random bits, base64url
--                             (22 characters), unique. Merchant rows only.
--   merchant_fee_bps          the merchant fee, fixed when the request is
--                             made, so a request made fee-free stays fee-free.
--   cancelled_at              when the merchant cancelled it.
--   state 'cancelled'         reachable only from 'accepted' (pending), through
--                             api_transition like every other state.
--
-- A merchant reference is at most 40 characters (the API's stays 120).
-- A payment that lands on a cancelled request is recorded, flagged for a
-- refund, and never marks it paid.
--
-- Additive: new columns with defaults, wider checks, and the two functions
-- replaced with the same signatures. Apply before deploying the code that
-- uses them. Service role only. Idempotent. A partial apply fails the
-- post-condition.

-- A changed rule gets a new name (test/schemaChecks.test.js).
alter table public.api_platforms drop constraint if exists api_platforms_created_by_check;
alter table public.api_platforms drop constraint if exists api_platforms_created_by_check_v2;
alter table public.api_platforms
  add constraint api_platforms_created_by_check_v2
  check (created_by in ('flizy', 'owner', 'merchant'));

alter table public.api_transactions add column if not exists source text not null default 'api';
alter table public.api_transactions add column if not exists description text;
alter table public.api_transactions add column if not exists public_token text;
alter table public.api_transactions add column if not exists merchant_fee_bps integer;
alter table public.api_transactions add column if not exists cancelled_at timestamptz;

alter table public.api_transactions drop constraint if exists api_transactions_state_check;
alter table public.api_transactions drop constraint if exists api_transactions_state_check_v2;
alter table public.api_transactions
  add constraint api_transactions_state_check_v2 check (state in (
    'accepted', 'queued', 'submitted', 'confirmed', 'claim_pending',
    'failed', 'expired', 'refund_pending', 'refunded', 'cancelled'
  ));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_source_check') then
    alter table public.api_transactions add constraint api_transactions_source_check
      check (source in ('api', 'merchant'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_description_check') then
    alter table public.api_transactions add constraint api_transactions_description_check
      check (description is null or char_length(description) <= 140);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_public_token_check') then
    alter table public.api_transactions add constraint api_transactions_public_token_check
      check (public_token is null or public_token ~ '^[A-Za-z0-9_-]{22}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_merchant_fee_check') then
    alter table public.api_transactions add constraint api_transactions_merchant_fee_check
      check (merchant_fee_bps is null or merchant_fee_bps between 0 and 1000);
  end if;
  -- A merchant request is a payment with a share token and a fixed fee, and a short reference.
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_merchant_shape_check') then
    alter table public.api_transactions add constraint api_transactions_merchant_shape_check
      check (
        source <> 'merchant'
        or (kind = 'payment' and public_token is not null and merchant_fee_bps is not null
            and (reference is null or char_length(reference) <= 40))
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_cancelled_check') then
    alter table public.api_transactions add constraint api_transactions_cancelled_check
      check ((state = 'cancelled') = (cancelled_at is not null));
  end if;
end;
$$;

create unique index if not exists api_transactions_public_token_idx
  on public.api_transactions (public_token) where public_token is not null;

create index if not exists api_transactions_merchant_idx
  on public.api_transactions (platform_id, created_at desc) where source = 'merchant';

-- The one way an API transaction changes state. Adds accepted -> cancelled,
-- and writes no webhook event for a merchant request.
create or replace function public.api_transition(
  p_transaction_id uuid,
  p_to_state text,
  p_detail jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_state text;
  tx_kind text;
  tx_platform uuid;
  tx_source text;
  allowed text[];
  event_id uuid;
begin
  select state, kind, platform_id, source into current_state, tx_kind, tx_platform, tx_source
  from public.api_transactions
  where id = p_transaction_id
  for update;

  if current_state is null then
    raise exception 'api transaction not found';
  end if;

  allowed := case current_state
    when 'accepted' then array['queued', 'submitted', 'expired', 'failed', 'cancelled']
    when 'queued' then array['submitted', 'failed']
    when 'submitted' then array['confirmed', 'claim_pending', 'failed']
    when 'claim_pending' then array['confirmed', 'expired', 'refund_pending']
    when 'expired' then array['refund_pending']
    when 'refund_pending' then array['refunded']
    else array[]::text[]
  end;

  if p_to_state is null or not (p_to_state = any (allowed)) then
    raise exception 'api transition % -> % is not allowed', current_state, p_to_state;
  end if;

  update public.api_transactions
  set state = p_to_state,
      updated_at = now(),
      cancelled_at = case when p_to_state = 'cancelled' then now() else cancelled_at end
  where id = p_transaction_id;

  if tx_source = 'merchant' then
    return null;
  end if;

  insert into public.api_webhook_events (platform_id, transaction_id, type, payload)
  values (
    tx_platform,
    p_transaction_id,
    tx_kind || '.' || p_to_state,
    jsonb_build_object(
      'object', tx_kind,
      'id', p_transaction_id,
      'state', p_to_state,
      'previous_state', current_state,
      'detail', coalesce(p_detail, '{}'::jsonb)
    )
  )
  returning id into event_id;

  return event_id;
end;
$$;

revoke all on function public.api_transition(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.api_transition(uuid, text, jsonb) to service_role;

-- Same as 20261203120000_api_checkout_receiver.sql, plus: a payment on a
-- cancelled request is its own outcome ('after_cancel', flagged, never paid),
-- and a merchant request writes no webhook event.
create or replace function public.api_record_payment(
  p_transaction_id uuid,
  p_tx_hash text,
  p_log_index integer,
  p_payer text,
  p_units numeric,
  p_payee_account_id uuid,
  p_payee_address text,
  p_asset text,
  p_token_address text,
  p_amount_text text,
  p_fee_units numeric default 0
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  tx public.api_transactions;
  receipt_id uuid;
  total numeric;
  fees numeric;
  fee numeric := coalesce(p_fee_units, 0);
  ev_type text;
  outcome text;
begin
  select * into tx from public.api_transactions where id = p_transaction_id and kind = 'payment' for update;
  if tx.id is null then
    raise exception 'api payment not found';
  end if;
  if p_units is null or p_units <= 0 then
    raise exception 'api payment units must be positive';
  end if;
  if fee < 0 or fee > p_units then
    raise exception 'api payment fee must be between 0 and the units paid';
  end if;

  insert into public.api_payment_receipts (transaction_id, tx_hash, log_index, payer, units, late, fee_units)
  values (p_transaction_id, lower(p_tx_hash), p_log_index, lower(p_payer), p_units, tx.state in ('expired', 'cancelled'), fee)
  on conflict (tx_hash, log_index) do nothing
  returning id into receipt_id;
  if receipt_id is null then
    return 'duplicate';
  end if;

  -- The platform's History, like any payment from outside Flizy.
  insert into public.external_payments (tx_hash, log_index, invoice_id, payer_address, payee_account_id, payee_address, asset, token_address, amount_units, amount, note)
  values (lower(p_tx_hash), p_log_index, tx.invoice_id, lower(p_payer), p_payee_account_id, lower(p_payee_address), p_asset, p_token_address, p_units, p_amount_text, tx.reference)
  on conflict (tx_hash, log_index) do nothing;

  -- The payer's units count toward the amount, fee included: the customer pays
  -- the price, and the platform receives it less the fee.
  total := tx.received_units + p_units;
  fees := coalesce(tx.fee_amount::numeric, 0) + fee;
  update public.api_transactions
  set received_units = total,
      fee_amount = case when fees > 0 or tx.fee_amount is not null then fees::text else null end,
      updated_at = now()
  where id = tx.id;

  if tx.state = 'accepted' and total >= tx.amount::numeric then
    update public.api_transactions set overpaid = total > tx.amount::numeric, settled_at = now(), tx_hash = lower(p_tx_hash) where id = tx.id;
    perform public.api_transition(tx.id, 'submitted', jsonb_build_object('tx_hash', lower(p_tx_hash)));
    perform public.api_transition(tx.id, 'confirmed', jsonb_build_object('tx_hash', lower(p_tx_hash), 'received_units', total::text, 'fee_units', fees::text, 'overpaid', total > tx.amount::numeric));
    return 'confirmed';
  end if;

  if tx.state = 'accepted' then
    ev_type := 'payment.partially_paid';
    outcome := 'partial';
  elsif tx.state = 'expired' then
    ev_type := 'payment.received_after_expiry';
    outcome := 'late';
  elsif tx.state = 'cancelled' then
    ev_type := 'payment.received_after_cancel';
    outcome := 'after_cancel';
  else
    update public.api_transactions set overpaid = true where id = tx.id;
    ev_type := 'payment.received_after_settlement';
    outcome := 'extra';
  end if;
  if tx.source <> 'merchant' then
    insert into public.api_webhook_events (platform_id, transaction_id, type, payload)
    values (
      tx.platform_id,
      tx.id,
      ev_type,
      jsonb_build_object(
        'object', 'payment',
        'id', tx.id,
        'state', tx.state,
        'detail', jsonb_build_object('tx_hash', lower(p_tx_hash), 'units', p_units::text, 'received_units', total::text, 'fee_units', fee::text)
      )
    );
  end if;
  return outcome;
end;
$$;

revoke all on function public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric) to service_role;

do $$
begin
  if (
    select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'api_transactions'
      and column_name in ('source', 'description', 'public_token', 'merchant_fee_bps', 'cancelled_at')
  ) <> 5 then
    raise exception 'a merchant request column is missing';
  end if;
  if (
    select count(*) from pg_constraint
    where conname in ('api_transactions_source_check', 'api_transactions_description_check', 'api_transactions_public_token_check',
                      'api_transactions_merchant_fee_check', 'api_transactions_merchant_shape_check', 'api_transactions_cancelled_check')
  ) <> 6 then
    raise exception 'a merchant request check is missing';
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conname = 'api_transactions_state_check_v2')) not like '%cancelled%' then
    raise exception 'api_transactions_state_check_v2 does not allow cancelled';
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conname = 'api_platforms_created_by_check_v2')) not like '%merchant%' then
    raise exception 'api_platforms_created_by_check_v2 does not allow merchant';
  end if;
  if to_regclass('public.api_transactions_public_token_idx') is null then
    raise exception 'api_transactions_public_token_idx is missing';
  end if;
  if position('cancelled' in pg_get_functiondef('public.api_transition(uuid, text, jsonb)'::regprocedure)) = 0 then
    raise exception 'api_transition does not allow cancelled';
  end if;
  if position('after_cancel' in pg_get_functiondef('public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric)'::regprocedure)) = 0 then
    raise exception 'api_record_payment does not know cancelled requests';
  end if;
end;
$$;

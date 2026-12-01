-- Flizy Pay API checkouts paid through FlizyCheckoutReceiver, with Flizy's fee.
--
-- FlizyCheckoutReceiver (deployments/giwa-sepolia.json, "checkoutReceiver")
-- takes a quote Flizy signed and splits each payment: the platform gets the
-- amount less the fee, Flizy's treasury gets the fee, in one transaction, and
-- CheckoutPaid(invoiceId, payer, payee, token, amount, fee) says so.
--
--   api_transactions.checkout_receiver  the receiver a checkout is paid
--                                       through, set when it is created. A
--                                       checkout without one (created before
--                                       this) is paid through
--                                       FlizyPaymentReceiver, with no fee. One
--                                       with one counts only that receiver's
--                                       events, so it cannot be paid around
--                                       the fee.
--   api_transactions.fee_amount         on a payment: the fees taken so far,
--                                       in base units (on a payout it already
--                                       is that payout's fee)
--   api_payment_receipts.fee_units      the fee taken from that one payment
--   api_payment_receipts.fee_recorded_at
--                                       when its fee_ledger row was written;
--                                       null until then (the VPS writes it,
--                                       priced, and retries until it lands)
--   fee_ledger                          source_kind 'checkout' (source_id an
--                                       api_payment_receipts row) and kind
--                                       'api_checkout', under the renamed rules
--                                       fee_ledger_source_kind_check_v2 and
--                                       fee_ledger_kind_check_v2
--
-- api_record_payment gains p_fee_units, defaulting to 0, so a caller from
-- before this keeps working, and its webhook details carry fee_units.
--
-- Service role only, like every api_ table. Idempotent. A partial apply fails
-- the post-condition.

alter table public.api_transactions add column if not exists checkout_receiver text;
alter table public.api_transactions drop constraint if exists api_transactions_checkout_receiver_check;
alter table public.api_transactions
  add constraint api_transactions_checkout_receiver_check
  check (checkout_receiver is null or (kind = 'payment' and checkout_receiver ~ '^0x[0-9a-f]{40}$'));

alter table public.api_payment_receipts add column if not exists fee_units numeric(78, 0) not null default 0;
alter table public.api_payment_receipts add column if not exists fee_recorded_at timestamptz;
alter table public.api_payment_receipts drop constraint if exists api_payment_receipts_fee_check;
alter table public.api_payment_receipts
  add constraint api_payment_receipts_fee_check
  check (fee_units >= 0 and fee_units <= units);
create index if not exists api_payment_receipts_fee_due_idx
  on public.api_payment_receipts (created_at) where fee_units > 0 and fee_recorded_at is null;

-- A changed rule gets a new name (test/schemaChecks.test.js), so a database
-- still holding the old one never looks complete.
alter table public.fee_ledger drop constraint if exists fee_ledger_source_kind_check;
alter table public.fee_ledger drop constraint if exists fee_ledger_source_kind_check_v2;
alter table public.fee_ledger
  add constraint fee_ledger_source_kind_check_v2 check (source_kind in ('transfer', 'claim', 'checkout'));
alter table public.fee_ledger drop constraint if exists fee_ledger_kind_check;
alter table public.fee_ledger drop constraint if exists fee_ledger_kind_check_v2;
alter table public.fee_ledger
  add constraint fee_ledger_kind_check_v2 check (kind in ('p2p', 'merchant', 'swap', 'api_payout', 'api_checkout', 'adjustment'));

drop function if exists public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text);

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
  values (p_transaction_id, lower(p_tx_hash), p_log_index, lower(p_payer), p_units, tx.state = 'expired', fee)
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
  else
    update public.api_transactions set overpaid = true where id = tx.id;
    ev_type := 'payment.received_after_settlement';
    outcome := 'extra';
  end if;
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
  return outcome;
end;
$$;

revoke all on function public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric) to service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_transactions' and column_name = 'checkout_receiver'
  ) then
    raise exception 'api_transactions.checkout_receiver is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_payment_receipts' and column_name = 'fee_units'
  ) then
    raise exception 'api_payment_receipts.fee_units is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_payment_receipts' and column_name = 'fee_recorded_at'
  ) then
    raise exception 'api_payment_receipts.fee_recorded_at is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_checkout_receiver_check') then
    raise exception 'api_transactions_checkout_receiver_check is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_payment_receipts_fee_check') then
    raise exception 'api_payment_receipts_fee_check is missing';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'fee_ledger_kind_check_v2' and pg_get_constraintdef(oid) like '%api_checkout%'
  ) then
    raise exception 'fee_ledger_kind_check_v2 does not allow api_checkout';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'fee_ledger_source_kind_check_v2' and pg_get_constraintdef(oid) like '%checkout%'
  ) then
    raise exception 'fee_ledger_source_kind_check_v2 does not allow checkout';
  end if;
  if exists (select 1 from pg_constraint where conname in ('fee_ledger_kind_check', 'fee_ledger_source_kind_check')) then
    raise exception 'the old fee_ledger rules are still there';
  end if;
  if to_regprocedure('public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric)') is null then
    raise exception 'api_record_payment with p_fee_units is missing';
  end if;
  if to_regprocedure('public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text)') is not null then
    raise exception 'the old api_record_payment is still there';
  end if;
  if has_function_privilege('anon', 'public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric)', 'execute') then
    raise exception 'anon can run api_record_payment';
  end if;
end;
$$;

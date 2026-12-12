-- Merchant Mode slice 4: one transaction settles one merchant request.
--
--   merchant_settlements  the transaction that settled each merchant request:
--                         transaction_id is the key (a request settles once),
--                         tx_hash is unique (a transaction settles one request).
--
-- api_record_payment writes it in the same database transaction as the
-- settlement. A merchant payment whose transaction already settled another
-- request is recorded with its receipt, as every payment is, but does not settle
-- this one: the outcome is 'tx_used', and the merchant refunds it by hand. An
-- error here would not do: the money has already moved on chain, and a
-- recording that fails would be tried again for ever.
--
-- Same function as 20261211140000_merchant_requests.sql plus that check. API
-- checkouts are unchanged.
--
-- Additive: a new table and the function replaced with the same signature.
-- Apply before deploying the code that relies on it. Service role only.
-- Idempotent. A partial apply fails the post-condition.

create table if not exists public.merchant_settlements (
  transaction_id uuid primary key references public.api_transactions (id) on delete cascade,
  tx_hash text not null,
  settled_at timestamptz not null default now(),
  constraint merchant_settlements_tx_hash_key unique (tx_hash),
  constraint merchant_settlements_tx_hash_check check (tx_hash ~ '^0x[0-9a-f]{64}$')
);

alter table public.merchant_settlements enable row level security;
revoke all on table public.merchant_settlements from public, anon, authenticated;
grant all on table public.merchant_settlements to service_role;

comment on table public.merchant_settlements is
  'The transaction that settled each merchant request: one per request, one request per transaction. Service role only.';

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
  claimed uuid;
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

  if tx.state = 'accepted' and total >= tx.amount::numeric and tx.source = 'merchant' then
    -- One transaction settles one merchant request, and a request settles once.
    insert into public.merchant_settlements (transaction_id, tx_hash)
    values (tx.id, lower(p_tx_hash))
    on conflict do nothing
    returning transaction_id into claimed;
    if claimed is null then
      return 'tx_used';
    end if;
  end if;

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
  if to_regclass('public.merchant_settlements') is null then
    raise exception 'merchant_settlements is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'merchant_settlements_tx_hash_key') then
    raise exception 'merchant_settlements_tx_hash_key is missing';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.merchant_settlements'::regclass) then
    raise exception 'merchant_settlements has row level security off';
  end if;
  if position('tx_used' in pg_get_functiondef('public.api_record_payment(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric)'::regprocedure)) = 0 then
    raise exception 'api_record_payment does not hold one transaction to one merchant request';
  end if;
end;
$$;

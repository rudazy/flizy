-- Merchant Mode slice 8: pricing and sponsored gas.
--
--   accounts.merchant_pilot_until   a pilot merchant pays no merchant fee on
--                                   requests made before this time. Null: not
--                                   in the pilot. Set by Flizy (docs/OPERATIONS.md).
--   api_transactions.merchant_fee_reason  why a merchant request has the fee it
--                                   has: 'fees_off', 'pilot', 'allowance' or
--                                   'fee'. Only 'allowance' requests use up the
--                                   monthly free volume, so a pilot or a spell
--                                   with fees off never eats into it. Null on
--                                   every row made before this migration.
--   gas_topups.purpose              'general' (default, every existing row) or
--                                   'merchant': gas sponsored for a customer
--                                   paying a fee-free merchant request. Merchant
--                                   top-ups have their own daily caps and never
--                                   count against the general ones, so merchant
--                                   volume cannot starve everyone else's.
--   gas_topups.merchant_account_id  the business a merchant top-up was for.
--   gas_topups status 'capped'      a merchant top-up not made because a
--                                   merchant cap was reached: the payment went
--                                   ahead on the customer's own gas, and the row
--                                   is kept for review.
--
-- A changed rule gets a new name (test/schemaChecks.test.js):
-- gas_topups_status_check_v2 replaces gas_topups_status_check.
--
-- Additive: new nullable columns, one with a default, a wider check. Apply
-- before deploying the code that uses them. Service role only. Idempotent. A
-- partial apply fails the post-condition.

alter table public.accounts add column if not exists merchant_pilot_until timestamptz;

alter table public.api_transactions add column if not exists merchant_fee_reason text;

alter table public.gas_topups add column if not exists purpose text not null default 'general';
alter table public.gas_topups add column if not exists merchant_account_id uuid references public.accounts (id) on delete set null;

alter table public.gas_topups drop constraint if exists gas_topups_status_check;
alter table public.gas_topups drop constraint if exists gas_topups_status_check_v2;
alter table public.gas_topups
  add constraint gas_topups_status_check_v2 check (status in ('pending', 'sent', 'failed', 'capped'));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'api_transactions_merchant_fee_reason_check') then
    alter table public.api_transactions add constraint api_transactions_merchant_fee_reason_check
      check (merchant_fee_reason is null or merchant_fee_reason in ('fees_off', 'pilot', 'allowance', 'fee'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gas_topups_purpose_check') then
    alter table public.gas_topups add constraint gas_topups_purpose_check
      check (purpose in ('general', 'merchant'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gas_topups_merchant_check') then
    alter table public.gas_topups add constraint gas_topups_merchant_check
      check ((purpose = 'merchant') = (merchant_account_id is not null));
  end if;
end;
$$;

create index if not exists gas_topups_purpose_created_idx
  on public.gas_topups (purpose, created_at desc);

create index if not exists gas_topups_merchant_created_idx
  on public.gas_topups (merchant_account_id, created_at desc) where merchant_account_id is not null;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'accounts' and column_name = 'merchant_pilot_until'
  ) then
    raise exception 'accounts.merchant_pilot_until is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_transactions' and column_name = 'merchant_fee_reason'
  ) or not exists (select 1 from pg_constraint where conname = 'api_transactions_merchant_fee_reason_check') then
    raise exception 'api_transactions.merchant_fee_reason or its check is missing';
  end if;
  if (
    select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'gas_topups' and column_name in ('purpose', 'merchant_account_id')
  ) <> 2 then
    raise exception 'a gas_topups merchant column is missing';
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conname = 'gas_topups_status_check_v2')) not like '%capped%' then
    raise exception 'gas_topups_status_check_v2 does not allow capped';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gas_topups_purpose_check')
     or not exists (select 1 from pg_constraint where conname = 'gas_topups_merchant_check') then
    raise exception 'a gas_topups merchant check is missing';
  end if;
end;
$$;

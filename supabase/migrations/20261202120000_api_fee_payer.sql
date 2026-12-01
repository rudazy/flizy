-- Who pays the fee on a Flizy Pay API payout.
--
--   api_transactions.fee_payer  'recipient'  the fee comes out of the amount: the
--                                            platform's wallet sends the amount,
--                                            the person gets the amount less the
--                                            fee
--                               'platform'   the fee goes on top: the person gets
--                                            the full amount, the platform's
--                                            wallet sends the amount plus the fee
--
-- The API defaults to 'recipient' and the platform may choose 'platform' per
-- payout (web/lib/apiPayouts.ts). Every payout before this column was charged
-- to the platform, so existing rows become 'platform', and so does the column
-- default: the site always writes the value, and a row written by code from
-- before this migration is still charged the way that code charges it.
--
-- Service role only, like every api_ table. Idempotent. A partial apply fails
-- the post-condition.

alter table public.api_transactions add column if not exists fee_payer text;
update public.api_transactions set fee_payer = 'platform' where fee_payer is null;
alter table public.api_transactions alter column fee_payer set default 'platform';
alter table public.api_transactions alter column fee_payer set not null;

alter table public.api_transactions drop constraint if exists api_transactions_fee_payer_check;
alter table public.api_transactions
  add constraint api_transactions_fee_payer_check
  check (fee_payer in ('recipient', 'platform'));

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'api_transactions' and column_name = 'fee_payer'
      and is_nullable = 'NO' and column_default like '''platform''%'
  ) then
    raise exception 'api_transactions.fee_payer is missing, nullable or without its default';
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'api_transactions_fee_payer_check'
  ) then
    raise exception 'api_transactions_fee_payer_check is missing';
  end if;
end;
$$;

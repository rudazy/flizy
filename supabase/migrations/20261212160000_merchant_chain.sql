-- Merchant Mode slice 10: the chain each merchant row ran on, so the pilot
-- figures on the traction dashboard are always split testnet and mainnet by
-- the row itself, never by whichever chain the deployment runs today.
--
--   api_transactions.chain_id    the chain a merchant request was made for
--                                (set at creation, web/lib/merchantRequests.ts)
--   gas_topups.chain_id          the chain a top-up was paid on (set when it is
--                                made, lib/gasTopup.js, web/lib/gasTopup.ts)
--   merchant_referrals.chain_id  the chain whose paid requests qualified the
--                                business (lib/merchantReferral.js)
--
-- Backfill: every merchant request, every top-up and every referral so far
-- ran on GIWA Sepolia (chain id 91342), the only chain Merchant Mode and the
-- gas top-up have run on. Rows written from now on carry their own chain.
--
-- Additive: nullable columns, then a backfill of the rows above. Idempotent:
-- the backfill only fills rows still null. One transaction; a partial apply
-- rolls back, and the post-condition fails it loudly.

begin;

alter table public.api_transactions add column if not exists chain_id integer;
alter table public.gas_topups add column if not exists chain_id integer;
alter table public.merchant_referrals add column if not exists chain_id integer;

update public.api_transactions set chain_id = 91342 where source = 'merchant' and chain_id is null;
update public.gas_topups set chain_id = 91342 where chain_id is null;
update public.merchant_referrals set chain_id = 91342 where chain_id is null;

create index if not exists api_transactions_merchant_chain_idx
  on public.api_transactions (chain_id, created_at desc) where source = 'merchant';

do $$
begin
  if (
    select count(*) from information_schema.columns
    where table_schema = 'public' and column_name = 'chain_id'
      and table_name in ('api_transactions', 'gas_topups', 'merchant_referrals')
  ) <> 3 then
    raise exception 'a chain_id column is missing';
  end if;
  if exists (select 1 from public.api_transactions where source = 'merchant' and chain_id is null)
     or exists (select 1 from public.gas_topups where chain_id is null)
     or exists (select 1 from public.merchant_referrals where chain_id is null) then
    raise exception 'a merchant row has no chain_id after the backfill';
  end if;
end;
$$;

commit;

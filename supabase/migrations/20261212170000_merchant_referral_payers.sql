-- Merchant referrals: a payer counts towards qualifying at most one business
-- per referrer, and at most one business overall within a cooldown.
--
-- Without this, one referrer could have the same few payers pay several shell
-- businesses and qualify each of them. The qualifier (lib/merchantReferral.js)
-- now records which payers counted for each qualified business, and leaves a
-- payer out of a later qualification when that payer already counted
--   - for any business of the same referrer, ever; or
--   - for any business at all within MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS
--     (90 by default).
--
--   merchant_referral_payers    one row per qualified business and payer phone
--     merchant_account_id       the business that qualified
--     referrer_account_id       its referrer
--     payer_account_id          the paying account, kept for review
--     payer_key                 sha256 of the payer's phone (E.164), hex: a
--                               person is a phone here, as in the payer rule,
--                               and the number itself is not stored
--     qualified_at              when the business qualified
--
--   record_merchant_referral(p_referral jsonb, p_payers jsonb)
--     writes the merchant_referrals row and its payer rows in one statement,
--     so a referral is never recorded without the payers that block reuse.
--     Returns false, and writes nothing, when the business is already
--     recorded.
--
-- New table and function, service role only. Idempotent. One transaction: a
-- partial apply rolls back, and the post-condition fails it loudly.

begin;

create table if not exists public.merchant_referral_payers (
  merchant_account_id uuid not null references public.merchant_referrals (merchant_account_id) on delete cascade,
  referrer_account_id uuid not null references public.accounts (id) on delete cascade,
  payer_account_id uuid references public.accounts (id) on delete set null,
  payer_key text not null,
  qualified_at timestamptz not null,
  constraint merchant_referral_payers_pkey primary key (merchant_account_id, payer_key),
  constraint merchant_referral_payers_key_check check (payer_key ~ '^[0-9a-f]{64}$')
);

create index if not exists merchant_referral_payers_key_idx
  on public.merchant_referral_payers (payer_key, qualified_at desc);

comment on table public.merchant_referral_payers is
  'Payers (by hashed phone) that counted for each qualified merchant referral; a payer counts for one business per referrer.';

alter table public.merchant_referral_payers enable row level security;
revoke all on table public.merchant_referral_payers from public, anon, authenticated;
grant all on table public.merchant_referral_payers to service_role;

create or replace function public.record_merchant_referral(p_referral jsonb, p_payers jsonb)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_merchant uuid := (p_referral ->> 'merchant_account_id')::uuid;
  v_referrer uuid := (p_referral ->> 'referrer_account_id')::uuid;
  v_at timestamptz := (p_referral ->> 'qualified_at')::timestamptz;
begin
  if p_payers is null or jsonb_typeof(p_payers) <> 'array' or jsonb_array_length(p_payers) = 0 then
    raise exception 'record_merchant_referral: payers must be a non-empty array';
  end if;

  insert into public.merchant_referrals (
    merchant_account_id, referrer_account_id, qualified_at, paid_requests, distinct_payers,
    allowance_usd_micro, reward_from, reward_until, chain_id
  ) values (
    v_merchant,
    v_referrer,
    v_at,
    (p_referral ->> 'paid_requests')::integer,
    (p_referral ->> 'distinct_payers')::integer,
    (p_referral ->> 'allowance_usd_micro')::bigint,
    (p_referral ->> 'reward_from')::date,
    (p_referral ->> 'reward_until')::date,
    (p_referral ->> 'chain_id')::integer
  )
  on conflict (merchant_account_id) do nothing;
  if not found then
    return false;
  end if;

  insert into public.merchant_referral_payers (merchant_account_id, referrer_account_id, payer_account_id, payer_key, qualified_at)
  select v_merchant, v_referrer, nullif(e ->> 'payer_account_id', '')::uuid, e ->> 'payer_key', v_at
  from jsonb_array_elements(p_payers) as e
  on conflict (merchant_account_id, payer_key) do nothing;
  return true;
end;
$$;

revoke all on function public.record_merchant_referral(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_merchant_referral(jsonb, jsonb) to service_role;

do $$
begin
  if to_regclass('public.merchant_referral_payers') is null then
    raise exception 'merchant_referral_payers is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'merchant_referral_payers_key_check') then
    raise exception 'merchant_referral_payers_key_check is missing';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.merchant_referral_payers'::regclass) then
    raise exception 'merchant_referral_payers has no row level security';
  end if;
  if to_regprocedure('public.record_merchant_referral(jsonb, jsonb)') is null then
    raise exception 'record_merchant_referral is missing';
  end if;
  if has_function_privilege('anon', 'public.record_merchant_referral(jsonb, jsonb)', 'execute') then
    raise exception 'record_merchant_referral is callable by anon';
  end if;
end;
$$;

commit;

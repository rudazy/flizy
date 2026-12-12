-- Merchant Mode slice 9: merchant referral records.
--
-- A business that joined through another account's invite link qualifies as a
-- referred merchant once it has Merchant Mode on, its invite has passed the
-- counting gate, and it has enough paid requests from enough distinct payers
-- who are not the business, its referrer or linked to each other
-- (lib/merchantReferral.js). One row per qualified business, written once.
--
--   merchant_account_id   the referred business; one row each, ever
--   referrer_account_id   the account whose invite link it joined through
--   qualified_at          when it qualified
--   paid_requests         paid requests that counted, at qualification
--   distinct_payers       distinct payer groups among them, at qualification
--   allowance_usd_micro   extra free monthly volume granted to the referrer,
--                         fixed at qualification (micro-USD; tUSD is 1:1)
--   reward_from           the first calendar month (UTC) the extra applies to
--   reward_until          the first month it no longer applies to
--
-- Kept apart from reward_entries (fee rewards): each is recorded and paid on
-- its own. Testnet: points only, no value.
--
-- New table, service role only. Idempotent. A partial apply fails the
-- post-condition.

create table if not exists public.merchant_referrals (
  merchant_account_id uuid primary key references public.accounts (id) on delete cascade,
  referrer_account_id uuid not null references public.accounts (id) on delete cascade,
  qualified_at timestamptz not null default now(),
  paid_requests integer not null,
  distinct_payers integer not null,
  allowance_usd_micro bigint not null,
  reward_from date not null,
  reward_until date not null,
  constraint merchant_referrals_self_check check (merchant_account_id <> referrer_account_id),
  constraint merchant_referrals_counts_check check (paid_requests > 0 and distinct_payers > 0),
  constraint merchant_referrals_allowance_check check (allowance_usd_micro >= 0),
  constraint merchant_referrals_window_check check (reward_until >= reward_from)
);

create index if not exists merchant_referrals_referrer_idx
  on public.merchant_referrals (referrer_account_id, reward_until);

comment on table public.merchant_referrals is
  'Referred businesses that qualified (Merchant Mode), one row each, written once.';

alter table public.merchant_referrals enable row level security;
revoke all on table public.merchant_referrals from public, anon, authenticated;
grant all on table public.merchant_referrals to service_role;

do $$
begin
  if to_regclass('public.merchant_referrals') is null then
    raise exception 'merchant_referrals is missing';
  end if;
  if (
    select count(*) from pg_constraint
    where conrelid = 'public.merchant_referrals'::regclass
      and conname in (
        'merchant_referrals_self_check',
        'merchant_referrals_counts_check',
        'merchant_referrals_allowance_check',
        'merchant_referrals_window_check'
      )
  ) <> 4 then
    raise exception 'a merchant_referrals check is missing';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.merchant_referrals'::regclass) then
    raise exception 'merchant_referrals has no row level security';
  end if;
  if has_table_privilege('anon', 'public.merchant_referrals', 'select') then
    raise exception 'merchant_referrals is readable by anon';
  end if;
end;
$$;

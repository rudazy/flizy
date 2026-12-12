-- Merchant Mode slice 8 follow-up: gas_topups.merchant_account_id must not be
-- nulled when its account is deleted.
--
-- 20261212130000_merchant_pricing.sql made the column reference accounts with
-- "on delete set null", but gas_topups_merchant_check requires a merchant id
-- on every row with purpose = 'merchant'. Deleting an account that has
-- merchant top-ups would therefore fail on the check, with a confusing error,
-- halfway through the delete. "on delete restrict" makes the refusal explicit
-- and immediate: such an account cannot be deleted until its merchant top-up
-- rows are dealt with (docs/OPERATIONS.md, Gas top-up).
--
-- The old key has the name Postgres generated, so it is found by its column,
-- not by name. Every foreign key on gas_topups (merchant_account_id) that is
-- not "restrict" is dropped, and gas_topups_merchant_account_fkey_v2 is added
-- when missing. Idempotent: a second run changes nothing. One transaction: a
-- partial apply rolls back, and the post-condition fails it loudly.

begin;

do $$
declare
  k record;
begin
  for k in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
    where c.conrelid = 'public.gas_topups'::regclass
      and c.contype = 'f'
      and a.attname = 'merchant_account_id'
      and c.confdeltype <> 'r'
  loop
    execute format('alter table public.gas_topups drop constraint %I', k.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.gas_topups'::regclass and conname = 'gas_topups_merchant_account_fkey_v2'
  ) then
    alter table public.gas_topups
      add constraint gas_topups_merchant_account_fkey_v2
      foreign key (merchant_account_id) references public.accounts (id) on delete restrict;
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.gas_topups'::regclass
      and conname = 'gas_topups_merchant_account_fkey_v2'
      and contype = 'f'
      and confdeltype = 'r'
      and confrelid = 'public.accounts'::regclass
  ) then
    raise exception 'gas_topups_merchant_account_fkey_v2 is missing or not on delete restrict';
  end if;
  if exists (
    select 1
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
    where c.conrelid = 'public.gas_topups'::regclass
      and c.contype = 'f'
      and a.attname = 'merchant_account_id'
      and c.confdeltype <> 'r'
  ) then
    raise exception 'a gas_topups.merchant_account_id foreign key still nulls on delete';
  end if;
end;
$$;

commit;

-- merchant_referral_payers.payer_key is HMAC-SHA256 of the payer's phone
-- (E.164) under MERCHANT_REFERRAL_HMAC_KEY, a server-side key set on the VPS
-- only, not the plain SHA-256 that 20261212170000_merchant_referral_payers.sql
-- describes. A plain hash of a phone number can be reversed by trying every
-- number; the keyed one cannot without the key.
--
-- No data changes: the table is new and no released code has written to it.
-- The column keeps its shape (64 hex characters). This records the meaning
-- in the database, where the earlier file's comment is now wrong.
--
-- Comment only. Idempotent. One transaction; the post-condition fails loudly.

begin;

comment on column public.merchant_referral_payers.payer_key is
  'HMAC-SHA256 of the payer phone (E.164) under MERCHANT_REFERRAL_HMAC_KEY, hex. Never a plain hash. Changing the key makes existing rows unrecognisable.';

do $$
begin
  if coalesce(col_description('public.merchant_referral_payers'::regclass, (
    select attnum from pg_attribute
    where attrelid = 'public.merchant_referral_payers'::regclass and attname = 'payer_key'
  )), '') not like 'HMAC-SHA256%' then
    raise exception 'merchant_referral_payers.payer_key is not described as HMAC-SHA256';
  end if;
end;
$$;

commit;

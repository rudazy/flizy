-- Merchant Mode slice 1: the business profile.
--
-- Merchant Mode is the existing business switch (accounts.is_business,
-- 20261116140000_business_accounts.sql). This adds what a customer sees of the
-- business, all optional and all set by its owner from Account > Business
-- (web/app/api/account/business):
--
--   business_name                 display name, 2 to 50 characters
--   business_category             one of the categories in web/lib/businessProfile.ts
--   business_description          up to 160 characters
--   business_logo_path            a random file name in the business-logos bucket
--   business_contact              how customers reach the business, up to 80 characters
--   business_verification_status  'unverified' until a real verification step
--                                 exists. The app never writes 'verified' today,
--                                 and nothing shows a verified badge.
--
-- The country is the account's existing default_country_iso.
--
-- business-logos is a private bucket: a logo is streamed by
-- /api/business/logo/{file}, which serves only the current logo of an account
-- that is a business now. A file name is 32 random hex characters, never the
-- account id.
--
-- Additive: new nullable columns, one column with a default, and a bucket.
-- Apply before deploying the code that reads them. Service role only, like
-- every column on accounts. Idempotent. A partial apply fails the
-- post-condition.

alter table public.accounts add column if not exists business_name text;
alter table public.accounts add column if not exists business_category text;
alter table public.accounts add column if not exists business_description text;
alter table public.accounts add column if not exists business_logo_path text;
alter table public.accounts add column if not exists business_contact text;
alter table public.accounts add column if not exists business_verification_status text not null default 'unverified';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_name_check') then
    alter table public.accounts add constraint accounts_business_name_check
      check (business_name is null or char_length(business_name) between 2 and 50);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_category_check') then
    alter table public.accounts add constraint accounts_business_category_check
      check (business_category is null or business_category in (
        'food', 'retail', 'online_shop', 'services', 'digital', 'freelance', 'education', 'health', 'other'
      ));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_description_check') then
    alter table public.accounts add constraint accounts_business_description_check
      check (business_description is null or char_length(business_description) <= 160);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_logo_path_check') then
    alter table public.accounts add constraint accounts_business_logo_path_check
      check (business_logo_path is null or business_logo_path ~ '^[a-f0-9]{32}\.(webp|jpg|png)$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_contact_check') then
    alter table public.accounts add constraint accounts_business_contact_check
      check (business_contact is null or char_length(business_contact) <= 80);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounts_business_verification_check') then
    alter table public.accounts add constraint accounts_business_verification_check
      check (business_verification_status in ('unverified', 'verified'));
  end if;
end;
$$;

create index if not exists accounts_business_logo_path_idx
  on public.accounts (business_logo_path) where business_logo_path is not null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('business-logos', 'business-logos', false, 524288, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

do $$
begin
  if (
    select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'accounts'
      and column_name in ('business_name', 'business_category', 'business_description', 'business_logo_path', 'business_contact', 'business_verification_status')
  ) <> 6 then
    raise exception 'a business profile column is missing';
  end if;
  if (
    select count(*) from pg_constraint
    where conname in ('accounts_business_name_check', 'accounts_business_category_check', 'accounts_business_description_check',
                      'accounts_business_logo_path_check', 'accounts_business_contact_check', 'accounts_business_verification_check')
  ) <> 6 then
    raise exception 'a business profile check is missing';
  end if;
  if not exists (select 1 from storage.buckets where id = 'business-logos' and public = false) then
    raise exception 'business-logos bucket is missing or public';
  end if;
end;
$$;

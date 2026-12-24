-- Drops the old whatsapp_identities copies; the channel_identities indexes cover the same lookups.
drop index if exists public.whatsapp_identities_account_idx;
drop index if exists public.whatsapp_identities_phone_idx;

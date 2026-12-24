-- Pins search_path on trigger and helper functions (Supabase lint 0011).
-- All bodies already use schema-qualified tables or pg_catalog built-ins.
alter function public.channel_identities_enforce_one_phone() set search_path = '';
alter function public.identity_events_append_only() set search_path = '';
alter function public.invite_append_only() set search_path = '';
alter function public.invite_attributions_set_once() set search_path = '';
alter function public.set_updated_at() set search_path = '';
alter function public.task_submissions_window() set search_path = '';
alter function public.trusted_addresses_apply_hold() set search_path = '';
alter function public.username_reserved_key(text) set search_path = '';

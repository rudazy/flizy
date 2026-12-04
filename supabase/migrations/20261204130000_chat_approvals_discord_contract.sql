-- Discord chats can ask for approvals (step 2 of 2: contract).
--
-- Drops the old chat_approvals_channel_check, which allows WhatsApp and Telegram
-- only. chat_approvals_channel_check_v2 (step 1,
-- 20261204120000_chat_approvals_discord_expand.sql) already holds the channel
-- to whatsapp, telegram or discord.
--
-- Apply only after the code that checks for _v2 is running on every bot and on
-- the site. Code from before it checks for the old rule by name at startup and
-- would refuse to start without it.
--
-- Idempotent. Refuses to run before step 1, so the channel is never left
-- unchecked.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chat_approvals_channel_check_v2'
      and conrelid = 'public.chat_approvals'::regclass
  ) then
    raise exception 'apply 20261204120000_chat_approvals_discord_expand.sql first: chat_approvals_channel_check_v2 is missing';
  end if;
end;
$$;

alter table public.chat_approvals drop constraint if exists chat_approvals_channel_check;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'chat_approvals_channel_check'
      and conrelid = 'public.chat_approvals'::regclass
  ) then
    raise exception 'chat_approvals_channel_check is still there';
  end if;
end;
$$;

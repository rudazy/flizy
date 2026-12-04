-- Discord chats can ask for approvals (step 1 of 2: expand).
--
-- A chat unlocks, unlinks or approves a plan through a link to flizy.app, stored
-- in chat_approvals. Its channel rule allows WhatsApp and Telegram only, so a
-- Discord chat could never unlock, and REQUIRE_UNLOCK keeps money closed until
-- it does.
--
-- Two steps, so the bots running at any moment always find every rule their
-- startup schema check looks for:
--   1. this migration adds chat_approvals_channel_check_v2, which also allows
--      discord. The old rule stays, so Discord approvals are still refused.
--      Apply it before deploying the code that checks for _v2.
--   2. 20261204130000_chat_approvals_discord_contract.sql drops the old rule.
--      Apply it after that code is running everywhere. Discord approvals work
--      from then on.
--
-- Service role only, like the table. Idempotent. A partial apply fails the
-- post-condition.

alter table public.chat_approvals drop constraint if exists chat_approvals_channel_check_v2;
alter table public.chat_approvals
  add constraint chat_approvals_channel_check_v2
  check (channel in ('whatsapp', 'telegram', 'discord'));

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chat_approvals_channel_check_v2'
      and conrelid = 'public.chat_approvals'::regclass
      and pg_get_constraintdef(oid) like '%discord%'
  ) then
    raise exception 'chat_approvals_channel_check_v2 is missing or does not allow discord';
  end if;
end;
$$;

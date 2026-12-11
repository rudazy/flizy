-- Which networks Flizy money commands may use in one Discord server.
--
--   discord_server_networks  one row per server whose admin chose with
--                            /networks (lib/discord/bot.js); no row means every
--                            network Flizy supports. chains holds chain ids
--                            from lib/chains.js; set_by is the admin's Discord
--                            user id.
--
-- Additive: a new table only, so the deployed bots keep running; apply it
-- before deploying the code that reads it. Service role only: RLS on, no
-- policies. Idempotent. A partial apply fails the post-condition.

create table if not exists public.discord_server_networks (
  guild_id text primary key,
  chains text[] not null,
  set_by text not null,
  updated_at timestamptz not null default now(),
  constraint discord_server_networks_guild_id_check check (guild_id ~ '^[0-9]{17,20}$'),
  constraint discord_server_networks_chains_check check (cardinality(chains) between 1 and 25)
);

alter table public.discord_server_networks enable row level security;

revoke all on table public.discord_server_networks from public, anon, authenticated;
grant all on table public.discord_server_networks to service_role;

comment on table public.discord_server_networks is
  'Networks Flizy money commands may use in a Discord server, set by its admins with /networks. No row: every network. Service role only.';

do $$
begin
  if to_regclass('public.discord_server_networks') is null then
    raise exception 'discord_server_networks is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'discord_server_networks_guild_id_check')
     or not exists (select 1 from pg_constraint where conname = 'discord_server_networks_chains_check') then
    raise exception 'a discord_server_networks check is missing';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.discord_server_networks'::regclass) then
    raise exception 'discord_server_networks has row level security off';
  end if;
  if has_table_privilege('anon', 'public.discord_server_networks', 'select')
     or has_table_privilege('authenticated', 'public.discord_server_networks', 'select') then
    raise exception 'discord_server_networks is readable by anon or authenticated';
  end if;
end;
$$;

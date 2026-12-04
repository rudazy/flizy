/**
 * The links that add Flizy to Discord: to a server, or to a person's own
 * account (then usable in any server and in DMs). Built from the Discord
 * application's client id, DISCORD_OAUTH_CLIENT_ID, the same application people
 * sign in with: the bot lives in it.
 *
 * Format per Discord's OAuth2 docs (docs.discord.com, topics/oauth2):
 *   server   integration_type=0 with the bot scope, so the bot joins the server
 *            (and can direct-message its members); no permissions are asked
 *            for, because every reply goes through interactions
 *   account  integration_type=1 with applications.commands only
 *
 * Pure: the route (app/api/discord/add) reads the environment.
 */

export type DiscordInstall = 'server' | 'account';

const SNOWFLAKE = /^\d{17,20}$/;
const AUTHORIZE = 'https://discord.com/oauth2/authorize';

/** The install URL, or null when the client id is not a Discord id or `to` is unknown. */
export function discordInstallUrl(to: unknown, clientId: string | null | undefined): string | null {
  const id = String(clientId || '').trim();
  if (!SNOWFLAKE.test(id)) return null;
  if (to === 'server') return `${AUTHORIZE}?client_id=${id}&scope=applications.commands%20bot&integration_type=0`;
  if (to === 'account') return `${AUTHORIZE}?client_id=${id}&scope=applications.commands&integration_type=1`;
  return null;
}

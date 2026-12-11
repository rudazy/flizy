/**
 * Flizy's Discord slash commands.
 *
 * One command per entry of the chat menu (router.commandMenu(), the same list
 * Telegram shows, plus DISCORD_EXTRA_MENU), each with one free-text option,
 * `details`, so
 * `/send details: 10 tusd to ada` reaches the router as `send 10 tusd to ada`.
 * `/flizy` takes any chat command as typed, for whatever the menu leaves out.
 *
 * `details` is required on a command that means nothing on its own (/link
 * needs its code, /send what to send): the router's own check decides which,
 * so the list cannot drift. Discord then puts what is typed after the command
 * into the field, rather than sending the bare command and dropping the text.
 *
 * Every command is installable to a server and to a person's own account, and
 * usable in servers, in DMs with the bot and in other DMs. Replies are always
 * ephemeral (lib/discord/bot.js), so nobody else in a channel sees a command or
 * its answer.
 *
 * Pure: builds the JSON Discord takes; registering it is the bot's job.
 */

const { isFlizyCommandBody } = require('../commands/parse');

/** Discord's application integration types: installable to a server, and to a user. */
const INTEGRATION_TYPES = Object.freeze({ GUILD_INSTALL: 0, USER_INSTALL: 1 });
/** Discord's interaction contexts: in servers, in DMs with the bot, in other DMs. */
const CONTEXTS = Object.freeze({ GUILD: 0, BOT_DM: 1, PRIVATE_CHANNEL: 2 });
/** Discord's option type for a string. */
const STRING_OPTION = 3;

/** The longest text an option takes. Chat commands are short; a pasted link code or address fits. */
const MAX_DETAILS = 300;

/** The command that takes any chat command as typed. */
const FREE_TEXT_COMMAND = 'flizy';

const NAME_RE = /^[a-z0-9_-]{1,32}$/;

/**
 * Commands Discord lists that the shared chat menu leaves out. On Telegram a
 * command missing from the menu can still be typed; Discord reads no messages,
 * so there it would be reachable only through /flizy. Unlinking a chat should
 * be as easy to find as linking it.
 */
const DISCORD_EXTRA_MENU = Object.freeze([
  Object.freeze({ command: 'unlink', description: 'Settings: disconnect this chat from Flizy (PIN on Flizy)' }),
]);

/** Server admins' command: which networks Flizy money commands may use in the server. */
const NETWORKS_COMMAND = 'networks';
/** Discord's MANAGE_GUILD permission bit (1 << 5), as the API takes it: a string. */
const MANAGE_GUILD = '32';

/**
 * /networks, for members who can manage the server. Discord hides it from
 * everyone else by default; lib/discord/bot.js checks the permission again on
 * every use, since a server can change who sees a command.
 * @returns {object}
 */
function networksCommand() {
  return {
    type: 1,
    name: NETWORKS_COMMAND,
    description: 'Server admins: choose which networks Flizy money commands can use here',
    integration_types: [INTEGRATION_TYPES.GUILD_INSTALL],
    contexts: [CONTEXTS.GUILD],
    default_member_permissions: MANAGE_GUILD,
    options: [
      {
        type: STRING_OPTION,
        name: 'set',
        description: 'Networks to allow, separated by commas, or "all". Leave empty to see the current setting.',
        required: false,
        max_length: 200,
      },
    ],
  };
}

/**
 * The slash commands for a chat menu.
 * @param {Array<{ command: string, description: string }>} menu router.commandMenu()
 * @returns {Array<object>} application command JSON, ready for a bulk overwrite
 */
function slashCommands(menu) {
  const shared = {
    type: 1,
    integration_types: [INTEGRATION_TYPES.GUILD_INSTALL, INTEGRATION_TYPES.USER_INSTALL],
    contexts: [CONTEXTS.GUILD, CONTEXTS.BOT_DM, CONTEXTS.PRIVATE_CHANNEL],
  };
  const out = [];
  const seen = new Set();
  for (const entry of menu) {
    const name = String(entry.command || '');
    const description = String(entry.description || '');
    if (!NAME_RE.test(name)) throw new Error(`chat command name not allowed on Discord: ${name}`);
    if (description.length < 1 || description.length > 100) throw new Error(`description for ${name} must be 1 to 100 characters`);
    if (name === FREE_TEXT_COMMAND || name === NETWORKS_COMMAND || seen.has(name)) throw new Error(`duplicate Discord command: ${name}`);
    seen.add(name);
    out.push({
      ...shared,
      name,
      description,
      options: [
        {
          type: STRING_OPTION,
          name: 'details',
          description: 'Anything after the command, as you would type it in chat',
          // Required where the bare command is not one the router runs.
          required: !isFlizyCommandBody(name),
          max_length: MAX_DETAILS,
        },
      ],
    });
  }
  out.push({
    ...shared,
    name: FREE_TEXT_COMMAND,
    description: 'Any Flizy chat command, as you would type it',
    options: [
      {
        type: STRING_OPTION,
        name: 'command',
        description: 'For example: send 10 tusd to ada',
        required: true,
        max_length: MAX_DETAILS,
      },
    ],
  });
  return out;
}

/**
 * The chat text a slash command stands for: `/send details: 10 tusd to ada` is
 * `send 10 tusd to ada`, `/flizy command: balance` is `balance`. Empty when there
 * is nothing to run.
 *
 * A whole chat message pasted into `details` (the site's "Copy message" gives
 * `flizy link CODE`) is the same command: a leading `flizy` and a repeat of the
 * command's own name are dropped, so `/link details: flizy link CODE` is
 * `link CODE`, not `link flizy link CODE`.
 * @param {string} name
 * @param {(option: string) => string | null} getString the interaction's option reader
 * @returns {string}
 */
function commandText(name, getString) {
  const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (name === FREE_TEXT_COMMAND) return clean(getString('command'));
  if (!NAME_RE.test(String(name || ''))) return '';
  // NAME_RE allows only [a-z0-9_-], none of which needs escaping outside a class.
  const details = clean(getString('details')).replace(new RegExp(`^(?:flizy\\s+)?(?:${name}(?:\\s+|$))?`, 'i'), '');
  return clean(`${name} ${details}`);
}

module.exports = { INTEGRATION_TYPES, CONTEXTS, FREE_TEXT_COMMAND, MAX_DETAILS, DISCORD_EXTRA_MENU, NETWORKS_COMMAND, slashCommands, networksCommand, commandText };

/**
 * Flizy Discord client.
 *
 * Adapter only, like lib/telegram/bot.js: it turns a Discord interaction into a
 * router ctx and nothing else. No policy, no limits, no wallet logic.
 *
 * Private by construction. Flizy works through slash commands and buttons only:
 * it never reads a channel's messages, and every reply it sends is ephemeral, so
 * in a server nobody but the person who used a command sees the command or the
 * answer. There is no code path here that posts to a channel. The one message
 * sent outside an interaction is a direct message to the person a notice is
 * for (sendToIdentity), and only to someone who has used the bot
 * (lib/notify.js reachable).
 *
 * Discord's rules it works within (docs.discord.com, interactions):
 *   - an interaction is acknowledged within 3 seconds, so each command is
 *     deferred at once and answered by editing that reply;
 *   - the interaction token lasts 15 minutes; replies after that cannot be
 *     sent this way and are logged;
 *   - a message is at most 2000 characters, so longer replies are split;
 *   - an app installed to a person, used in a server it is not in, may send 5
 *     follow-ups per interaction. Every interaction is held to that: past it,
 *     replies are folded into the last message sent.
 *
 * The gateway connection carries interactions only: no privileged intent, no
 * message content.
 */

const { MessageFlags } = require('discord.js');
const { publicErrorMessage } = require('../sanitize');
const { CHANNELS, refreshDiscordDisplayHandle } = require('../identity');
const { config } = require('../config');
const notify = require('../notify');
const chatApprovals = require('../chatApprovals');
const { isAllowedButtonValue } = require('../chatButtons');
const { slashCommands, commandText } = require('./commands');

const CHANNEL = CHANNELS.DISCORD;
const EPHEMERAL = MessageFlags.Ephemeral;
const MAX_MESSAGE = 2000;
const MAX_FOLLOWUPS = 5;
/** Never ping anyone, even inside an ephemeral reply. */
const NO_MENTIONS = Object.freeze({ parse: [] });
const NOT_A_COMMAND = 'Not a Flizy command. Use /help for the list.';
const FAILED = 'Something went wrong on Flizy, so nothing was done. Try again shortly.';

/**
 * Discord errors that mean a direct message will never be accepted for this
 * person: 50007 "Cannot send messages to this user" (DMs closed, or no server
 * in common), 10013 "Unknown User". The outbox stops retrying on these.
 */
const PERMANENT_DM_CODES = Object.freeze(new Set([50007, 10013]));
const SNOWFLAKE = /^\d{17,20}$/;

/** Discord button styles. */
const STYLE = Object.freeze({ PRIMARY: 1, SECONDARY: 2, SUCCESS: 3, DANGER: 4, LINK: 5 });

/**
 * Split text into messages of at most `max` characters, preferring line breaks.
 * @param {string} text
 * @param {number} [max]
 * @returns {string[]}
 */
function splitMessage(text, max = MAX_MESSAGE) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return [s];
  const out = [];
  let rest = s;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * The router's buttons as Discord components: rows of at most 5, at most 5
 * rows. A value button carries its value as custom_id; a link button opens an
 * https URL. Anything else is left out.
 * @param {Array<Array<{ label: string, value?: string, url?: string }>>} [rows]
 * @returns {Array<object>}
 */
function toComponents(rows) {
  const buttons = [];
  for (const row of rows || []) {
    const line = [];
    for (const b of row || []) {
      const label = String(b.label || '').slice(0, 80);
      if (!label) continue;
      const url = typeof b.url === 'string' ? b.url.trim() : '';
      if (url) {
        if (/^https:\/\//i.test(url)) line.push({ type: 2, style: STYLE.LINK, label, url });
        continue;
      }
      const value = String(b.value || '').trim().toLowerCase();
      if (!isAllowedButtonValue(value) || value.length > 100) continue;
      const style = value === 'confirm' ? STYLE.SUCCESS : value === 'cancel' ? STYLE.DANGER : STYLE.SECONDARY;
      line.push({ type: 2, style, label, custom_id: value });
    }
    for (let i = 0; i < line.length; i += 5) buttons.push(line.slice(i, i + 5));
  }
  return buttons.slice(0, 5).map((components) => ({ type: 1, components }));
}

/**
 * Sends the router's replies for one interaction, ephemeral every time.
 *
 * mode 'deferred': a slash command, already deferred; the first reply edits it.
 * mode 'updated':  a button press, already acknowledged by removing the
 *                  buttons; every reply is a follow-up.
 */
class InteractionReplies {
  constructor(interaction, mode) {
    this.interaction = interaction;
    this.mode = mode;
    this.usedOriginal = mode !== 'deferred';
    this.followUps = 0;
    this.last = null;
    this.sentAny = false;
  }

  async send(text, buttons) {
    const parts = splitMessage(text);
    const components = toComponents(buttons);
    for (let i = 0; i < parts.length; i += 1) {
      const content = parts[i];
      const withButtons = i === parts.length - 1 ? components : [];
      await this.sendOne(content, withButtons);
    }
    this.sentAny = true;
  }

  async sendOne(content, components) {
    const payload = { content, components, allowedMentions: NO_MENTIONS };
    if (!this.usedOriginal) {
      this.usedOriginal = true;
      this.last = { original: true, content };
      await this.interaction.editReply(payload);
      return;
    }
    if (this.followUps < MAX_FOLLOWUPS) {
      this.followUps += 1;
      const message = await this.interaction.followUp({ ...payload, flags: EPHEMERAL });
      this.last = { id: message && message.id, content };
      return;
    }
    // Out of follow-ups: fold this into the last message sent.
    const merged = splitMessage(`${this.last.content}\n\n${content}`)[0];
    this.last.content = merged;
    const edit = { content: merged, components, allowedMentions: NO_MENTIONS };
    if (this.last.original) await this.interaction.editReply(edit);
    else await this.interaction.webhook.editMessage(this.last.id, edit);
  }
}

class DiscordBot {
  /**
   * @param {{ token?: string, router: { handle: Function, commandMenu: Function }, client?: object, log?: object,
   *   refreshHandle?: (userId: string, username: string) => Promise<void>,
   *   wiring?: { registerChannelSender: Function, startOutboxDrain: Function, startApprovalWatcher: Function } }} opts
   *   client is the discord.js Client. Tests pass stand-ins for it, for a
   *   refreshHandle that touches no database, and for the notice wiring.
   */
  constructor({ token, router, client, log = console, refreshHandle = refreshDiscordDisplayHandle, wiring }) {
    this.token = token;
    this.router = router;
    this.client = client || null;
    this.log = log;
    this.refreshHandle = refreshHandle;
    this.wiring = wiring || {
      registerChannelSender: notify.registerChannelSender,
      startOutboxDrain: notify.startOutboxDrain,
      startApprovalWatcher: chatApprovals.startApprovalWatcher,
    };
  }

  /**
   * A notice to one person, as a direct message: split at 2000 characters, and
   * never pinging anyone. Throws on failure; an error Discord will repeat for
   * ever (PERMANENT_DM_CODES, or an id that is not a Discord user id) is marked
   * err.permanent so the outbox stops retrying it.
   * @param {string} externalId Discord user id
   * @param {string} body
   */
  async sendToIdentity(externalId, body) {
    const id = String(externalId || '');
    if (!SNOWFLAKE.test(id)) {
      const err = new Error('not a Discord user id');
      err.permanent = true;
      throw err;
    }
    if (!this.client) throw new Error('Discord client not started');
    try {
      const user = await this.client.users.fetch(id);
      const dm = await user.createDM();
      for (const content of splitMessage(body)) {
        await dm.send({ content, allowedMentions: NO_MENTIONS });
      }
    } catch (err) {
      if (err && PERMANENT_DM_CODES.has(Number(err.code))) err.permanent = true;
      throw err;
    }
  }

  /**
   * The router ctx for one interaction. No requestPhone: Discord cannot share a
   * verified phone number, and the router asks for it only where the channel
   * offers one.
   */
  buildCtx(interaction, replies) {
    const user = interaction.user;
    const externalId = String(user.id);
    return {
      channel: CHANNEL,
      externalId,
      key: `${CHANNEL}:${externalId}`,
      displayHandle: user.username ? String(user.username) : null,
      raw: { userId: externalId, guildId: interaction.guildId || null, channelId: interaction.channelId || null },
      reply: (text, opts = {}) => replies.send(text, opts.buttons),
      resolveVerifiedPhone: async () => null,
      // Called on a command that carried a PIN. A slash command's options are
      // part of the interaction, not a message in the channel, and the reply is
      // ephemeral: there is nothing in the channel to delete.
      forgetMessage: async () => {},
    };
  }

  async handleInteraction(interaction) {
    try {
      if (!interaction || !interaction.user || interaction.user.bot) return;
      // Keep display_handle fresh so others can pay this person by @name.
      // Fire-and-forget: never hold up a command on a soft metadata write.
      if (interaction.user.username) void this.refreshHandle(String(interaction.user.id), String(interaction.user.username));
      if (interaction.isChatInputCommand && interaction.isChatInputCommand()) {
        await this.handleCommand(interaction);
      } else if (interaction.isButton && interaction.isButton()) {
        await this.handleButton(interaction);
      }
    } catch (err) {
      this.log.error(`[discord] interaction failed: ${publicErrorMessage(err)}`);
    }
  }

  async handleCommand(interaction) {
    // Acknowledge first: Discord drops an interaction not answered in 3 seconds.
    await interaction.deferReply({ flags: EPHEMERAL });
    const replies = new InteractionReplies(interaction, 'deferred');
    const text = commandText(interaction.commandName, (name) => interaction.options.getString(name));
    if (text) {
      try {
        await this.router.handle(this.buildCtx(interaction, replies), text);
      } catch (err) {
        this.log.error(`[discord] router: ${publicErrorMessage(err)}`);
        if (!replies.sentAny) await replies.send(FAILED);
        return;
      }
    }
    // The router stays quiet on text it does not recognise; the deferred reply
    // must still be answered, or it spins until it times out.
    if (!replies.sentAny) await replies.send(NOT_A_COMMAND);
  }

  async handleButton(interaction) {
    const value = String(interaction.customId || '').trim().toLowerCase();
    // Remove the buttons from the message pressed (which also acknowledges the
    // press), so it cannot be pressed twice. Only the person the ephemeral
    // message was for can see it, so the presser is that person.
    await interaction.update({ components: [] });
    if (!isAllowedButtonValue(value)) return;
    const replies = new InteractionReplies(interaction, 'updated');
    await this.router.handle(this.buildCtx(interaction, replies), value);
  }

  /** Connect, publish the commands, and listen. */
  async start() {
    if (!this.token) throw new Error('DISCORD_BOT_TOKEN is not set');
    if (!this.client) {
      const { Client, Events } = require('discord.js');
      // No intents: interactions arrive without any, and Flizy reads no messages.
      this.client = new Client({ intents: [] });
      this.client.once(Events.ClientReady, () => void this.onReady());
      this.client.on(Events.InteractionCreate, (interaction) => void this.handleInteraction(interaction));
    }
    await this.client.login(this.token);
  }

  async onReady() {
    // Notices for Discord users: sent from here, queued ones drained from here,
    // and approvals this process opened answered from here.
    this.wiring.registerChannelSender(CHANNEL, (externalId, body) => this.sendToIdentity(externalId, body));
    this.wiring.startOutboxDrain(CHANNEL, config.outboxDrainMs);
    this.wiring.startApprovalWatcher();
    const commands = slashCommands(this.router.commandMenu());
    try {
      await this.client.application.commands.set(commands);
      this.log.info(`Flizy Discord client is ready: ${this.client.user.tag}, ${commands.length} commands published`);
    } catch (err) {
      this.log.error(`[discord] publishing commands failed: ${publicErrorMessage(err)}`);
    }
  }

  stop() {
    if (this.client) void this.client.destroy();
  }
}

module.exports = { DiscordBot, InteractionReplies, splitMessage, toComponents, MAX_MESSAGE, MAX_FOLLOWUPS, PERMANENT_DM_CODES };

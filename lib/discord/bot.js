/**
 * Flizy Discord client.
 *
 * Adapter only, like lib/telegram/bot.js: it turns a Discord interaction into a
 * router ctx, with the networks the server allows when it is in one
 * (lib/discordServerNetworks.js; the router enforces them). The one command
 * it answers itself is /networks, which server admins use to choose them. No
 * policy, no limits, no wallet logic.
 *
 * Private by construction. Flizy works through slash commands, buttons, select
 * menus and text boxes (modals) only: it never reads a channel's messages, so a
 * question that WhatsApp answers by typing is answered on the private reply's
 * own controls here. Every reply it sends is ephemeral, so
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

const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { publicErrorMessage } = require('../sanitize');
const { CHANNELS, refreshDiscordDisplayHandle } = require('../identity');
const { config } = require('../config');
const notify = require('../notify');
const chatApprovals = require('../chatApprovals');
const { ASK_KINDS, answerText, isAllowedButtonValue } = require('../chatButtons');
const { slashCommands, networksCommand, commandText, MAX_DETAILS, DISCORD_EXTRA_MENU, NETWORKS_COMMAND } = require('./commands');
const serverNetworksModule = require('../discordServerNetworks');
const { listChains } = require('../chains');

const CHANNEL = CHANNELS.DISCORD;
const EPHEMERAL = MessageFlags.Ephemeral;
const MAX_MESSAGE = 2000;
const MAX_FOLLOWUPS = 5;
/** Never ping anyone, even inside an ephemeral reply. */
const NO_MENTIONS = Object.freeze({ parse: [] });
const NOT_A_COMMAND = 'Not a Flizy command. Use /help for the list.';
const FAILED = 'Something went wrong on Flizy, so nothing was done. Try again shortly.';
const SETTINGS_UNREADABLE = "Could not read this server's Flizy settings, so nothing was done. Try again shortly.";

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

/** The custom_id of a select menu: its chosen option's value is the answer. */
const MENU_ID = 'pick';
/** custom_id prefixes: a button that opens a text box, and the box when sent. */
const ASK_PREFIX = 'ask:';
const ANSWER_PREFIX = 'answer:';
/** The text box's one field. */
const ANSWER_FIELD = 'text';

/**
 * A select menu from the router's { menu, options }: at most 25 options, each
 * value one a button could send. Null when nothing is left to pick.
 */
function toSelectMenu(spec) {
  const options = [];
  for (const o of spec.options || []) {
    const label = String((o && o.label) || '').slice(0, 100);
    const value = String((o && o.value) || '').trim().toLowerCase();
    if (!label || !isAllowedButtonValue(value) || value.length > 100) continue;
    if (options.some((x) => x.value === value)) continue;
    options.push({ label, value });
    if (options.length === 25) break;
  }
  if (!options.length) return null;
  return { type: 3, custom_id: MENU_ID, placeholder: String(spec.menu || 'Pick one').slice(0, 150), min_values: 1, max_values: 1, options };
}

/**
 * The router's buttons as Discord components: rows of at most 5, at most 5
 * rows. A value button carries its value as custom_id; a link button opens an
 * https URL; an ask button ({ ask: kind }, lib/chatButtons.js ASK_KINDS) opens
 * a text box; a { menu, options } entry is a select menu, which fills a row on
 * its own. Anything else is left out.
 * @param {Array<Array<{ label?: string, value?: string, url?: string, ask?: string, menu?: string, options?: Array<object> }>>} [rows]
 * @returns {Array<object>}
 */
function toComponents(rows) {
  const out = [];
  for (const row of rows || []) {
    const line = [];
    for (const b of row || []) {
      if (!b) continue;
      if (typeof b.menu === 'string' && Array.isArray(b.options)) {
        const menu = toSelectMenu(b);
        if (menu) out.push([menu]);
        continue;
      }
      const label = String(b.label || '').slice(0, 80);
      if (!label) continue;
      const url = typeof b.url === 'string' ? b.url.trim() : '';
      if (url) {
        if (/^https:\/\//i.test(url)) line.push({ type: 2, style: STYLE.LINK, label, url });
        continue;
      }
      if (b.ask !== undefined) {
        if (Object.prototype.hasOwnProperty.call(ASK_KINDS, b.ask)) {
          line.push({ type: 2, style: STYLE.PRIMARY, label, custom_id: `${ASK_PREFIX}${b.ask}` });
        }
        continue;
      }
      const value = String(b.value || '').trim().toLowerCase();
      if (!isAllowedButtonValue(value) || value.length > 100) continue;
      const style = value === 'confirm' ? STYLE.SUCCESS : value === 'cancel' ? STYLE.DANGER : STYLE.SECONDARY;
      line.push({ type: 2, style, label, custom_id: value });
    }
    for (let i = 0; i < line.length; i += 5) out.push(line.slice(i, i + 5));
  }
  return out.slice(0, 5).map((components) => ({ type: 1, components }));
}

/**
 * The text box an ask button opens: one short line, at most MAX_DETAILS
 * characters, the same limit as a slash command's details.
 * @param {keyof typeof ASK_KINDS} kind
 */
function answerModal(kind) {
  const k = ASK_KINDS[kind];
  return {
    custom_id: `${ANSWER_PREFIX}${kind}`,
    title: k.title,
    components: [
      {
        type: 1,
        components: [
          { type: 4, custom_id: ANSWER_FIELD, style: 1, label: k.label, placeholder: k.placeholder, required: true, min_length: 1, max_length: MAX_DETAILS },
        ],
      },
    ],
  };
}

/** The kind named after a custom_id prefix, if it is one of ASK_KINDS. */
function kindAfter(prefix, customId) {
  const id = String(customId || '');
  if (!id.startsWith(prefix)) return null;
  const kind = id.slice(prefix.length);
  return Object.prototype.hasOwnProperty.call(ASK_KINDS, kind) ? kind : null;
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
  constructor({ token, router, client, log = console, refreshHandle = refreshDiscordDisplayHandle, wiring, serverNetworks = serverNetworksModule }) {
    this.serverNetworks = serverNetworks;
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

  /**
   * buildCtx, plus the networks the server allows when the interaction is in
   * one (lib/discordServerNetworks.js): null outside a server or when the
   * server chose nothing. When the setting cannot be read, says so and returns
   * null, so nothing runs on a guess.
   */
  async ctxFor(interaction, replies) {
    const ctx = this.buildCtx(interaction, replies);
    if (!interaction.guildId) return ctx;
    try {
      ctx.allowedChains = await this.serverNetworks.allowedChainsFor(String(interaction.guildId));
    } catch (err) {
      this.log.error(`[discord] server networks: ${publicErrorMessage(err)}`);
      await replies.send(SETTINGS_UNREADABLE);
      return null;
    }
    return ctx;
  }

  /**
   * /networks: show or set the server's networks. Only in a server, only for
   * members with Manage Server, checked here and not only by Discord's
   * default, since a server can change who sees the command.
   */
  async handleNetworks(interaction, replies) {
    const sn = this.serverNetworks;
    if (!interaction.guildId) {
      await replies.send('Use /networks inside a server.');
      return;
    }
    const perms = interaction.memberPermissions;
    if (!perms || typeof perms.has !== 'function' || !perms.has(PermissionFlagsBits.ManageGuild)) {
      await replies.send('Only members who can manage this server can choose its Flizy networks.');
      return;
    }
    const guildId = String(interaction.guildId);
    const typed = String(interaction.options.getString('set') || '').trim();
    const all = listChains().map((c) => c.id);
    if (!typed) {
      const now = await sn.allowedChainsFor(guildId);
      await replies.send(
        [
          now === null ? 'Flizy money commands can use every network here.' : `Flizy money commands can use: ${now.length ? sn.networkNames(now) : 'none (the chosen networks are no longer supported)'}.`,
          `Networks Flizy supports: ${sn.networkNames(all)}.`,
          'To change it: /networks set: <networks, separated by commas> or /networks set: all',
        ].join('\n')
      );
      return;
    }
    const parsed = sn.parseNetworks(typed);
    if (parsed && !Array.isArray(parsed)) {
      await replies.send(`Not a network Flizy supports: ${parsed.unknown.join(', ')}.\nNetworks Flizy supports: ${sn.networkNames(all)}.`);
      return;
    }
    await sn.setAllowedChains(guildId, parsed, String(interaction.user.id));
    await replies.send(
      parsed === null || parsed.length === 0
        ? 'Done. Flizy money commands can use every network in this server.'
        : `Done. Flizy money commands in this server can use only: ${sn.networkNames(parsed)}.`
    );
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
      } else if (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) {
        await this.handleMenu(interaction);
      } else if (interaction.isModalSubmit && interaction.isModalSubmit()) {
        await this.handleAnswer(interaction);
      }
    } catch (err) {
      this.log.error(`[discord] interaction failed: ${publicErrorMessage(err)}`);
    }
  }

  async handleCommand(interaction) {
    // Acknowledge first: Discord drops an interaction not answered in 3 seconds.
    await interaction.deferReply({ flags: EPHEMERAL });
    const replies = new InteractionReplies(interaction, 'deferred');
    if (interaction.commandName === NETWORKS_COMMAND) {
      try {
        await this.handleNetworks(interaction, replies);
      } catch (err) {
        this.log.error(`[discord] networks: ${publicErrorMessage(err)}`);
        if (!replies.sentAny) await replies.send(FAILED);
      }
      return;
    }
    const text = commandText(interaction.commandName, (name) => interaction.options.getString(name));
    if (text) {
      try {
        const ctx = await this.ctxFor(interaction, replies);
        if (ctx) await this.router.handle(ctx, text);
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
    // A button for an answer no button can hold opens its text box. Opening it
    // is the acknowledgement, and the message keeps its buttons, so closing the
    // box without sending leaves the question as it was.
    const ask = kindAfter(ASK_PREFIX, interaction.customId);
    if (ask) {
      await interaction.showModal(answerModal(ask));
      return;
    }
    const value = String(interaction.customId || '').trim().toLowerCase();
    // Remove the buttons from the message pressed (which also acknowledges the
    // press), so it cannot be pressed twice. Only the person the ephemeral
    // message was for can see it, so the presser is that person.
    await interaction.update({ components: [] });
    if (!isAllowedButtonValue(value)) return;
    const replies = new InteractionReplies(interaction, 'updated');
    const ctx = await this.ctxFor(interaction, replies);
    if (ctx) await this.router.handle(ctx, value);
  }

  /** A pick from a select menu: the same as pressing a button with that value. */
  async handleMenu(interaction) {
    const values = Array.isArray(interaction.values) ? interaction.values : [];
    const value = String(values[0] || '').trim().toLowerCase();
    await interaction.update({ components: [] });
    if (interaction.customId !== MENU_ID || !isAllowedButtonValue(value)) return;
    const replies = new InteractionReplies(interaction, 'updated');
    const ctx = await this.ctxFor(interaction, replies);
    if (ctx) await this.router.handle(ctx, value);
  }

  /**
   * A text box sent: its line reaches the router exactly as typed text would on
   * WhatsApp, so the open question validates it the same way. Sent from the
   * private reply, it clears that reply's buttons; the answer comes as a
   * follow-up.
   */
  async handleAnswer(interaction) {
    const fromMessage = Boolean(interaction.isFromMessage && interaction.isFromMessage());
    if (fromMessage) await interaction.update({ components: [] });
    else await interaction.deferReply({ flags: EPHEMERAL });
    const replies = new InteractionReplies(interaction, fromMessage ? 'updated' : 'deferred');
    const kind = kindAfter(ANSWER_PREFIX, interaction.customId);
    let text = '';
    if (kind) {
      try {
        text = answerText(kind, String(interaction.fields.getTextInputValue(ANSWER_FIELD) || '').replace(/\s+/g, ' ').trim().slice(0, MAX_DETAILS));
      } catch {
        text = '';
      }
    }
    if (text) {
      try {
        const ctx = await this.ctxFor(interaction, replies);
        if (ctx) await this.router.handle(ctx, text);
      } catch (err) {
        this.log.error(`[discord] router: ${publicErrorMessage(err)}`);
        if (!replies.sentAny) await replies.send(FAILED);
        return;
      }
    }
    if (!replies.sentAny) await replies.send(NOT_A_COMMAND);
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
    const commands = [...slashCommands([...this.router.commandMenu(), ...DISCORD_EXTRA_MENU]), networksCommand()];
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

module.exports = { DiscordBot, InteractionReplies, splitMessage, toComponents, answerModal, MAX_MESSAGE, MAX_FOLLOWUPS, PERMANENT_DM_CODES };

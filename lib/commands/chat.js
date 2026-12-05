/**
 * How the bot talks to a channel: rendering, addressing, and the one send.
 *
 * Everything a handler needs to produce a message, and nothing about what the
 * message means. No database, no chain reads, no pending flow -- ethers is
 * here to format an address, never to reach a node -- and the only await is the
 * adapter call in reply(), which exists to swallow a channel error so a failed
 * send can never take down the turn that caused it.
 *
 * Pulled out of router.js ahead of the handlers, because it had to go first:
 * reply() and cmd() are called several hundred times between them, so a handler
 * group moved to its own module before this one would have had to import them
 * back from router and make the dependency circular. With this module in place
 * a handler group can move without router being involved at all.
 *
 * cmd() is the reason handlers never hardcode a command: WhatsApp reads
 * "flizy send", Telegram reads "/send", and a handler that writes either one
 * literally is wrong on the other channel.
 */

const { ethers } = require('ethers');
const { CHANNELS, normalizeChannel, identityTransferKey } = require('../identity');
const { publicErrorMessage } = require('../sanitize');
const { FUND_REASON } = require('../engine/fundingWall');
const { renderCommand, renderCommands } = require('./render');
const { ASK_KINDS } = require('../chatButtons');
const { formatAmount } = require('../amountDisplay');

/**
 * Trim an amount for display.
 *
 * Kept as a name because eleven call sites use it. The rule itself moved to
 * lib/amountDisplay.js, which the site mirrors, so chat and the dashboard
 * finally write the same number.
 */
function formatEth(value) {
  return formatAmount(value);
}

/** Mask address: first 3 and last 3 hex chars after 0x */
function shortAddress(addr) {
  try {
    const a = ethers.getAddress(addr);
    const hex = a.slice(2);
    return `0x${hex.slice(0, 3)}...${hex.slice(-3)}`;
  } catch {
    const s = String(addr || '');
    if (s.length < 10) return s;
    return `${s.slice(0, 5)}...${s.slice(-3)}`;
  }
}

function isTelegram(ctx) {
  return normalizeChannel(ctx.channel) === CHANNELS.TELEGRAM;
}

/** Discord: slash commands and buttons, every reply private to the person. */
function isDiscord(ctx) {
  return normalizeChannel(ctx.channel) === CHANNELS.DISCORD;
}

/** The channel shows buttons under a message: Telegram and Discord, not WhatsApp. */
function hasButtons(ctx) {
  return isTelegram(ctx) || isDiscord(ctx);
}

/**
 * Commands are slash commands, and anything else reaching the bot is meant for
 * it, so an unknown one is answered. WhatsApp stays quiet: a message there may
 * be ordinary chat.
 */
function usesSlashCommands(ctx) {
  return isTelegram(ctx) || isDiscord(ctx);
}

/**
 * Render a command the way this channel expects it to be typed.
 *
 * The ctx-shaped face of `renderCommand`. Callers without a ctx -- the
 * engine, and any notification that fans out to several channels -- write
 * a `{{cmd:...}}` marker instead, expanded at delivery.
 */
function cmd(ctx, body) {
  return renderCommand(body, ctx.channel);
}

/**
 * The chat half of a funding wall.
 *
 * The engine names the fund page and stops there, because it has no ctx and
 * cannot know this channel types `flizy deposit` rather than `/deposit`. Any
 * refusal built by `fundingWallText` carries FUND_REASON, and that is what
 * earns the second route — `notHeldText` deliberately does not.
 *
 * A decorator rather than a reply wrapper, so an existing reply site composes
 * it without changing shape.
 *
 * @param {object} ctx
 * @param {{ reason?: string }|null|undefined} result Engine result, as returned.
 * @param {string} text The message already built for this result.
 * @returns {string}
 */
function withFundHint(ctx, result, text) {
  if (result?.reason !== FUND_REASON) return text;
  return `${text}\nOr in chat: ${cmd(ctx, 'deposit')}`;
}

function channelName(ctx) {
  return isTelegram(ctx) ? 'Telegram' : isDiscord(ctx) ? 'Discord' : 'WhatsApp';
}

/** Key written to transfers.phone / claims.from_wa_sender for this identity. */
function transferKey(ctx) {
  return identityTransferKey(ctx.channel, ctx.externalId);
}

/**
 * Whether the Flizy account behind a chat is an admin.
 *
 * The one source is accounts.is_admin, set by hand in the SQL editor. Nothing
 * in the product grants it: no chat command, no phone list in the env, and not
 * the legacy users row a chat shares with its account. Admin opens the
 * operator commands (pool, escrow, users, credit) and nothing else: admins go
 * through the same lock, limits and confirm checks as everyone else.
 */
function isAdminAccount(account) {
  return account?.is_admin === true;
}

/**
 * Every admin account id, for operator alerts (lib/reconcile.js). Reading the
 * flag stays in this file: an alert grants nothing.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @returns {Promise<string[]>}
 */
async function adminAccountIds(supabase) {
  const { data, error } = await supabase.from('accounts').select('id').eq('is_admin', true);
  if (error) throw new Error(error.message);
  return (data || []).map((row) => row.id);
}

async function reply(ctx, text, opts) {
  try {
    // The last point before a message leaves, and the first one that knows
    // which channel it is leaving on. Engine copy is written channel-neutral.
    return await ctx.reply(renderCommands(text, ctx.channel), opts);
  } catch (err) {
    console.error(`[reply] ${ctx.key} failed:`, publicErrorMessage(err));
    return null;
  }
}

/** Confirm / cancel prompt with native buttons where the channel has them. */
function confirmButtons() {
  return [
    [
      { label: 'Confirm', value: 'confirm' },
      { label: 'Cancel', value: 'cancel' },
    ],
  ];
}

/**
 * Most NFTs offered as a numbered pick. Bounded by what one chat message and
 * one inline keyboard can carry; numberButtons caps at the same number, and a
 * longer collection is sent by id instead.
 */
const MAX_NFT_PICKS = 20;

/** Numbered picks for WhatsApp/Telegram choice prompts. */
function numberButtons(count) {
  const n = Math.min(Math.max(0, Number(count) || 0), MAX_NFT_PICKS);
  const labels = [];
  for (let i = 1; i <= n; i += 1) labels.push({ label: String(i), value: String(i) });
  const rows = [];
  for (let i = 0; i < labels.length; i += 5) rows.push(labels.slice(i, i + 5));
  rows.push([{ label: 'Cancel', value: 'cancel' }]);
  return rows;
}

/** Most options Discord puts in one select menu. */
const MAX_MENU_PICKS = 25;

/**
 * Discord only: the picks for a numbered list, on the private reply, standing
 * in for a typed number (Discord reads no messages). Up to 20 as buttons; a
 * longer list, or one where each row can also be declined, as select menus.
 * Every value is the word a typed answer would be ("3", "all", "decline 2",
 * "cancel"), so the router reads it exactly as it reads typed text.
 *
 * Undefined on other channels: their reply text and buttons are their own.
 *
 * @param {object} ctx
 * @param {number} count rows in the list
 * @param {{ all?: boolean, decline?: boolean }} [opts]
 * @returns {Array<Array<object>> | undefined}
 */
function discordPicks(ctx, count, { all = false, decline = false } = {}) {
  if (!isDiscord(ctx)) return undefined;
  const n = Math.min(Math.max(0, Math.floor(Number(count) || 0)), MAX_MENU_PICKS);
  const tail = [...(all ? [{ label: 'All', value: 'all' }] : []), { label: 'Cancel', value: 'cancel' }];
  const numbers = (prefix) => Array.from({ length: n }, (_, i) => ({ label: `${prefix}${i + 1}`, value: `${prefix.toLowerCase()}${i + 1}` }));
  if (n <= MAX_NFT_PICKS && !decline) {
    const picks = numbers('');
    const rows = [];
    for (let i = 0; i < picks.length; i += 5) rows.push(picks.slice(i, i + 5));
    rows.push(tail);
    return rows;
  }
  const rows = [[{ menu: 'Pick one', options: numbers('') }]];
  if (decline) rows.push([{ menu: 'Decline one', options: numbers('Decline ') }]);
  rows.push(tail);
  return rows;
}

/**
 * Discord only: a button that opens a text box for an answer no button can
 * hold (an amount, a name). What is entered reaches the router as typed text.
 * Undefined on other channels, where the answer is simply typed.
 *
 * @param {object} ctx
 * @param {keyof typeof ASK_KINDS} kind
 * @param {string} label the button's text, e.g. 'Enter amount'
 * @param {{ cancel?: boolean }} [opts] add a Cancel button beside it (default)
 * @returns {Array<Array<object>> | undefined}
 */
function discordAsk(ctx, kind, label, { cancel = true } = {}) {
  if (!isDiscord(ctx) || !ASK_KINDS[kind]) return undefined;
  return [[{ label, ask: kind }, ...(cancel ? [{ label: 'Cancel', value: 'cancel' }] : [])]];
}

/**
 * reply()'s options for some controls, or undefined when there are none, so a
 * channel without them is called exactly as before: reply(ctx, text).
 * @param {Array<Array<object>> | undefined} rows
 */
function withControls(rows) {
  return rows && rows.length ? { buttons: rows } : undefined;
}

module.exports = {
  formatEth,
  shortAddress,
  isTelegram,
  isDiscord,
  hasButtons,
  usesSlashCommands,
  cmd,
  withFundHint,
  channelName,
  transferKey,
  isAdminAccount,
  adminAccountIds,
  reply,
  confirmButtons,
  MAX_NFT_PICKS,
  numberButtons,
  MAX_MENU_PICKS,
  discordPicks,
  discordAsk,
  withControls,
};

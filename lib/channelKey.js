/**
 * How a chat identity is keyed, on its own so anything can normalize a
 * (channel, external id) pair without pulling in account lookups.
 *
 * lib/identity.js re-exports all of this, so existing call sites are unchanged.
 * It lives apart because lib/session.js and lib/linkAttempts.js need only the
 * normalizers, and lib/identity.js needs lib/linkAttempts.js: leaving them in
 * identity made that a require cycle.
 *
 * HARD RULE: an unrecognized channel is never silently treated as WhatsApp.
 * This used to return 'whatsapp' for anything that was not 'telegram', so a
 * typo, or a channel named in code before it was added to this list, produced
 * a WhatsApp read or write instead of an error. External ids are numeric on
 * every channel supported or planned (WhatsApp LIDs, Telegram user ids, later
 * GitHub and Discord and X ids), so that coercion could land one platform's id
 * on another platform's row. Unknown now means null, and every path that uses
 * a channel as part of a row key refuses it outright.
 */

const CHANNELS = Object.freeze({
  WHATSAPP: 'whatsapp',
  TELEGRAM: 'telegram',
  // Platform identities. External id is the platform's immutable numeric user
  // id, never the handle: handles are renamed and reassigned, the id is not.
  // Recognized here so identities can exist; nothing creates one yet.
  X: 'x',
  GITHUB: 'github',
  DISCORD: 'discord',
});

/**
 * Every channel this code may read or write.
 *
 * Adding one here is only half the change: channel_identities, sessions and
 * notifications each carry their own database CHECK constraint on the same
 * list, so a new channel needs its migration landed with it or the write fails.
 * The current list is widened by 20260801120000_platform_channels.sql.
 */
const KNOWN_CHANNELS = Object.freeze(new Set(Object.values(CHANNELS)));

/**
 * Platform channels, where an account may hold at most one identity.
 *
 * WhatsApp and Telegram are also one per account. That rule is not this set.
 * It lives in channelBind, and in channel_identities_account_chat_idx. A second
 * chat on the same app is refused until the existing one is unlinked.
 */
const PLATFORM_CHANNELS = Object.freeze(new Set([CHANNELS.X, CHANNELS.GITHUB, CHANNELS.DISCORD]));

/**
 * Channels a message can actually reach a person on.
 *
 * "Known" means the identity may exist. This means a process will pick the
 * message up and send it. Only the chat channels register a sender (index.js
 * for WhatsApp, lib/telegram/bot.js for Telegram, lib/discord/bot.js for
 * Discord) and only those drain the outbox, so anything queued for x or github
 * waits for a reader that does not exist.
 *
 * Discord is deliverable only to someone who has used the Discord bot
 * (lib/notify.js reachable): many link Discord on the site just to receive
 * claims, and never asked Flizy to message them there.
 *
 * An ordinary fan-out to an account that has linked one of those would write
 * such a row. It piles up for ever and the person is never told, which is worse
 * than not trying, because the sender believes they warned them.
 *
 * Adding a channel here is a promise that something drains it.
 */
const DELIVERABLE_CHANNELS = Object.freeze(new Set([CHANNELS.WHATSAPP, CHANNELS.TELEGRAM, CHANNELS.DISCORD]));

/**
 * Channels where an identity is reachable only once its owner has used the bot
 * there: a linked Discord account is first of all a claim identity.
 */
const NEEDS_BOT_USE = Object.freeze(new Set([CHANNELS.DISCORD]));

/** @param {string} raw */
function isPlatformChannel(raw) {
  const ch = normalizeChannel(raw);
  return ch !== null && PLATFORM_CHANNELS.has(ch);
}

/**
 * Can a notification queued for this channel ever be delivered?
 *
 * @param {string} raw
 */
function isDeliverableChannel(raw) {
  const ch = normalizeChannel(raw);
  return ch !== null && DELIVERABLE_CHANNELS.has(ch);
}

/**
 * Canonical channel key, or null when it is not one we know.
 *
 * Never throws. Callers on the inbound message path use the result as a
 * comparison (=== CHANNELS.TELEGRAM), where null simply means "not that
 * channel". Anything using the result as a row key must use assertChannel.
 *
 * @param {string} raw
 * @returns {string|null} channel key, or null when unrecognized
 */
function normalizeChannel(raw) {
  const c = String(raw || '').trim().toLowerCase();
  return KNOWN_CHANNELS.has(c) ? c : null;
}

/** @param {string} raw */
function isKnownChannel(raw) {
  return normalizeChannel(raw) !== null;
}

/**
 * Canonical channel key, or throw. Use this everywhere a channel becomes part
 * of a row key, so an unknown channel fails loudly instead of reading or
 * writing on somebody else's channel.
 *
 * @param {string} raw
 * @param {string} [context] caller name, for the message
 * @returns {string} channel key
 */
function assertChannel(raw, context = 'channel') {
  const ch = normalizeChannel(raw);
  if (!ch) {
    throw new Error(`${context}: unknown channel ${JSON.stringify(String(raw || ''))}`);
  }
  return ch;
}

/**
 * Canonical external id. Strips wid suffixes and a leading plus so the same
 * WhatsApp sender always resolves to one row.
 * @param {string} raw
 */
function normalizeExternalId(raw) {
  return String(raw || '')
    .split('@')[0]
    .trim()
    .replace(/^\+/, '');
}

/**
 * Key written to transfers.phone and matched by the site history view.
 * WhatsApp keeps its bare sender id so every historic row still resolves.
 * Other channels are namespaced so a Telegram user id can never collide with
 * somebody's phone digits.
 *
 * Lives here rather than in identity.js because lib/history.js is shared with
 * the web, and identity.js reaches the database. This is the one definition of
 * the rule; identity.js re-exports it so existing callers are unchanged.
 *
 * @param {string} channel
 * @param {string} externalId
 */
function identityTransferKey(channel, externalId) {
  const ch = assertChannel(channel, 'identityTransferKey');
  const id = normalizeExternalId(externalId);
  return ch === CHANNELS.WHATSAPP ? id : `${ch}:${id}`;
}

module.exports = {
  CHANNELS,
  KNOWN_CHANNELS,
  PLATFORM_CHANNELS,
  DELIVERABLE_CHANNELS,
  NEEDS_BOT_USE,
  normalizeChannel,
  isKnownChannel,
  isPlatformChannel,
  isDeliverableChannel,
  assertChannel,
  normalizeExternalId,
  identityTransferKey,
};

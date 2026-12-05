/**
 * How a command is written, for one channel.
 *
 * WhatsApp reads `flizy unlock`, Telegram and Discord read `/unlock`. Handlers have a ctx
 * and can ask `cmd()` directly. Two callers cannot:
 *
 *   - **The engine.** It has no ctx by design -- clients are adapters -- so its
 *     refusals used to hardcode the WhatsApp form and were simply wrong on
 *     Telegram, in twenty-one places.
 *   - **A notification.** `notifyAccount` composes one body and fans it out to
 *     every channel an account has linked, so there is no single correct
 *     rendering at the moment it is written. Someone linked to both channels
 *     would get one of them wrong whatever ctx was passed.
 *
 * So the copy carries a marker and the rendering happens at delivery, where the
 * channel is finally known. `{{cmd:unlock your-pin}}` becomes `/unlock
 * your-pin` or `flizy unlock your-pin` and nothing else -- the substitution
 * produces a command string, never behaviour, so a marker echoed back from a
 * user's own note is inert.
 */

const { CHANNELS, normalizeChannel } = require('../identity');

/** Deliberately loud: an unexpanded marker should be visible, not silent. */
const CMD_MARKER = /\{\{cmd:([^{}]{1,80})\}\}/g;

/**
 * How to answer an open question, per channel: `{{answer:confirm-send}}`.
 *
 * WhatsApp and Telegram read what is typed back, so they keep the typed wording,
 * word for word. Discord reads no messages: a question there is answered with
 * the buttons, menu or text box on the private reply (lib/discord/bot.js), so
 * the line points at those instead. Copy that has no ctx (the engine's plan
 * previews, the claim and request menus) carries the marker and is rendered at
 * delivery, like {{cmd:}}.
 *
 * Keys come from this fixed table only, so a marker inside a user's own note
 * can at most print one of these phrases.
 */
const ANSWERS = Object.freeze({
  'confirm-send': { typed: 'Reply CONFIRM to send, or CANCEL to stop.', discord: 'Confirm or cancel below.' },
  'confirm-hold': { typed: 'Reply CONFIRM to hold the funds, or CANCEL to stop.', discord: 'Confirm below to hold the funds, or cancel.' },
  'confirm-swap': { typed: 'Reply CONFIRM to swap, or CANCEL to stop.', discord: 'Confirm or cancel below.' },
  'pick-claims-cancel': {
    typed: 'Reply with number (1, 2, …) or All\nOr: cancel (close menu)',
    discord: 'Pick one below to cancel it, or All. Cancel closes the menu.',
  },
  'pick-claims-receive': {
    typed: 'Reply with number (1, 2, …) or All to receive\nOr: cancel (close menu)',
    discord: 'Pick one below to receive it, or All. Cancel closes the menu.',
  },
  'pick-requests-pay': {
    typed: 'Reply 1 / 2 / … or All to pay\nOr: decline 1\nOr: cancel (close menu)',
    discord: 'Pick one below to pay it, or one to decline. Cancel closes the menu.',
  },
  'pick-requests-cancel': {
    typed: 'Reply 1 / 2 / … or All to cancel\nOr: cancel (close menu)',
    discord: 'Pick one below to cancel it, or All. Cancel closes the menu.',
  },
});
const ANSWER_MARKER = /\{\{answer:([a-z-]{1,40})\}\}/g;

/**
 * One answer line, for one channel. Undefined for a key not in the table, so
 * the marker is left in place and shows.
 * @param {string} key
 * @param {string} channel
 * @returns {string | undefined}
 */
function renderAnswer(key, channel) {
  const entry = ANSWERS[key];
  if (!entry) return undefined;
  return normalizeChannel(channel) === CHANNELS.DISCORD ? entry.discord : entry.typed;
}

/**
 * One command, rendered for one channel. The single definition of the dialect.
 *
 * @param {string} body command without any prefix, e.g. 'unlock your-pin'
 * @param {string} channel
 * @returns {string}
 */
function renderCommand(body, channel) {
  const text = String(body == null ? '' : body).trim();
  const ch = normalizeChannel(channel);
  return ch === CHANNELS.TELEGRAM || ch === CHANNELS.DISCORD ? `/${text}` : `flizy ${text}`;
}

/**
 * Expand every `{{cmd:...}}` and `{{answer:...}}` marker in a message for one
 * channel.
 *
 * Cheap on the common path: most messages carry no marker and return untouched.
 *
 * @param {unknown} text
 * @param {string} channel
 * @returns {string}
 */
function renderCommands(text, channel) {
  let s = String(text == null ? '' : text);
  if (s.includes('{{answer:')) {
    s = s.replace(ANSWER_MARKER, (match, key) => {
      const line = renderAnswer(key, channel);
      return line === undefined ? match : line;
    });
  }
  if (!s.includes('{{cmd:')) return s;
  return s.replace(CMD_MARKER, (_match, body) => renderCommand(body, channel));
}

module.exports = {
  ANSWERS,
  renderAnswer,
  renderCommand,
  renderCommands,
};

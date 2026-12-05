/**
 * Every value a chat button may send back, on any channel that has buttons
 * (Telegram, Discord).
 *
 * Confirm / cancel, the numbered picks used by the choice and menu prompts
 * (1 to 25, the most options Discord puts in one menu), All, decline and
 * "decline N" in the request menus, save / skip after a first payment, and the
 * quick buy amounts under a pasted token (lib/buyAmounts.js: buy:<amount>:<tag>
 * or buy:edit:<tag>, answered only for the token they were made for). Each maps
 * onto a word the user could equally have typed, so the router validates it
 * against the pending flow exactly as it does typed text. Anything else is
 * ignored: a button is never a way into a wider surface.
 */

const { isBuyButton } = require('./buyAmounts');

/**
 * Answers no button can hold: an amount, a name. On Discord, which reads no
 * messages, the reply carries a button that opens a text box (a modal) instead,
 * and what is entered there reaches the router exactly as typed text would
 * (lib/discord/bot.js). Titles and labels stay within Discord's 45 characters.
 */
const ASK_KINDS = Object.freeze({
  amount: { title: 'Enter an amount', label: 'Amount', placeholder: 'For example 0.01' },
  // A bare name typed into this box can only mean that person: it is read as
  // @name, where WhatsApp asks for the @ so a stray word never wakes the bot.
  recipient: { title: 'Who to pay', label: '@username or Flizy number', placeholder: 'For example @ada', bareNameIsUsername: true },
  amounts: { title: 'Your quick buy amounts', label: 'Amounts in ETH, or reset', placeholder: '0.01 0.02 0.05 0.1 0.5' },
});

/**
 * The text a box's entry reaches the router as.
 * @param {keyof typeof ASK_KINDS} kind
 * @param {string} text already trimmed
 */
function answerText(kind, text) {
  const k = ASK_KINDS[kind];
  if (k && k.bareNameIsUsername && /^[a-z][a-z0-9]{2,23}$/i.test(text)) return `@${text}`;
  return text;
}

const WORDS = new Set(['confirm', 'cancel', 'all', 'save', 'skip', 'decline']);
const PICK = /^(?:decline )?([1-9]|1[0-9]|2[0-5])$/;

/**
 * @param {unknown} value the button's value, already trimmed and lowercased
 * @returns {boolean}
 */
function isAllowedButtonValue(value) {
  const data = String(value == null ? '' : value);
  return WORDS.has(data) || PICK.test(data) || isBuyButton(data);
}

module.exports = { ASK_KINDS, answerText, isAllowedButtonValue };

/**
 * Every value a chat button may send back, on any channel that has buttons
 * (Telegram, Discord).
 *
 * Confirm / cancel, the numbered picks used by the choice prompts (which
 * giwaforge to send, token or NFT), and the quick buy amounts under a pasted
 * token (lib/buyAmounts.js: buy:<amount>:<tag> or buy:edit:<tag>, answered only
 * for the token they were made for). Each maps onto a word the user could
 * equally have typed, so the router validates it against the pending flow
 * exactly as it does typed text. Anything else is ignored: a button is never a
 * way into a wider surface.
 */

const { isBuyButton } = require('./buyAmounts');

/**
 * @param {unknown} value the button's value, already trimmed and lowercased
 * @returns {boolean}
 */
function isAllowedButtonValue(value) {
  const data = String(value == null ? '' : value);
  return data === 'confirm' || data === 'cancel' || /^([1-9]|1[0-9]|20)$/.test(data) || isBuyButton(data);
}

module.exports = { isAllowedButtonValue };

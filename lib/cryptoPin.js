/**
 * Checking an unlock PIN against its stored hash, for the bot.
 * Mirror of verifyPin in web/lib/cryptoPin.ts (the site sets and checks PINs;
 * this side only checks). Same format: "<salt hex>:<scrypt hash hex>", scrypt
 * with N 16384, r 8, p 1. test/chatPinOnly.test.js checks a hash made by the
 * site verifies here.
 *
 * The bot never takes a PIN to unlock anything. It checks one only to tell
 * someone in an unlocked chat that the number they just typed was their PIN
 * (lib/router.js), so they can change it.
 */

const crypto = require('crypto');
const { promisify } = require('util');

// Asynchronous on purpose: scryptSync would hold the bot's event loop for every
// chat while one PIN is checked.
const scrypt = promisify(crypto.scrypt);

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Resolves true when pin matches the stored hash. Never rejects. */
async function verifyPin(pin, stored) {
  try {
    if (!stored || !String(stored).includes(':')) return false;
    const parts = String(stored).split(':');
    const saltHex = parts[0];
    const hashHex = parts.slice(1).join(':');
    if (!saltHex || !hashHex || saltHex.length % 2 !== 0 || hashHex.length % 2 !== 0) return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = await scrypt(String(pin), salt, expected.length, SCRYPT_PARAMS);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

module.exports = { verifyPin };

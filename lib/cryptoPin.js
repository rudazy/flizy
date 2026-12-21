/**
 * Checking an unlock PIN against its stored hash, for the bot.
 * Mirror of verifyPin in web/lib/cryptoPin.ts (the site sets, checks and
 * upgrades PINs; this side only checks). Same formats:
 *
 *   v1  "<salt hex>:<hash hex>"              scrypt(pin), N 2^14, r 8, p 1
 *   v2  "v2$pin$<logN>$<salt hex>$<hash hex>" scrypt(HMAC-SHA256(PIN_PEPPER, pin))
 *
 * test/pinHashDrift.test.js pins both formats to fixed vectors on both sides,
 * and test/chatPinOnly.test.js checks a hash made by the site verifies here.
 *
 * The bot never takes a PIN to unlock anything. It checks one only to tell
 * someone in an unlocked chat that the number they just typed was their PIN
 * (lib/router.js), so they can change it. It never rewrites a hash.
 */

const crypto = require('crypto');
const { pinPepper } = require('./pinPepper');

const V1_LOG_N = 14;
/** Stored costs accepted when reading: bounds the memory a bad row could ask for. */
const MIN_LOG_N = 14;
const MAX_LOG_N = 17;

// Asynchronous on purpose: the synchronous form would hold the bot's event loop
// for every chat while one PIN is checked.
function scrypt(secret, salt, keylen, logN) {
  const N = 2 ** logN;
  // scrypt needs 128 * N * r bytes; twice that leaves room.
  const maxmem = 2 * 128 * N * 8;
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, { N, r: 8, p: 1, maxmem }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function evenHex(s) {
  return s.length > 0 && s.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(s);
}

function parse(stored) {
  const s = String(stored ?? '');
  if (s.startsWith('v2$')) {
    const m = /^v2\$(pin|pw)\$(\d{1,2})\$([0-9a-fA-F]+)\$([0-9a-fA-F]+)$/.exec(s);
    if (!m) return null;
    const logN = Number(m[2]);
    if (logN < MIN_LOG_N || logN > MAX_LOG_N || !evenHex(m[3]) || !evenHex(m[4])) return null;
    return { version: 2, kind: m[1], logN, salt: Buffer.from(m[3], 'hex'), hash: Buffer.from(m[4], 'hex') };
  }
  if (!s.includes(':')) return null;
  const parts = s.split(':');
  const saltHex = parts[0];
  const hashHex = parts.slice(1).join(':');
  if (!evenHex(saltHex) || !evenHex(hashHex)) return null;
  return { version: 1, kind: null, logN: V1_LOG_N, salt: Buffer.from(saltHex, 'hex'), hash: Buffer.from(hashHex, 'hex') };
}

/** Resolves true when pin matches a v1 or v2 PIN hash. Never rejects. */
async function verifyPin(pin, stored, env = process.env) {
  try {
    const parsed = parse(stored);
    if (!parsed || (parsed.version === 2 && parsed.kind !== 'pin')) return false;
    const secret = parsed.version === 1 ? String(pin) : crypto.createHmac('sha256', pinPepper(env)).update(String(pin)).digest();
    const actual = await scrypt(secret, parsed.salt, parsed.hash.length, parsed.logN);
    return actual.length === parsed.hash.length && crypto.timingSafeEqual(parsed.hash, actual);
  } catch {
    return false;
  }
}

module.exports = { verifyPin };

/**
 * PIN_PEPPER: the server-side secret mixed into every v2 unlock PIN hash.
 *
 * A PIN is 4 to 12 digits. However slow the hash, a leaked database lets an
 * attacker try every PIN offline in minutes. The pepper is never in the
 * database: a v2 PIN hash is scrypt over HMAC-SHA256(PIN_PEPPER, pin), so a
 * copy of the database alone cannot be searched.
 *
 * The bots and the site must hold the identical value, like
 * WALLET_DERIVATION_SECRET. Losing it stops every v2 PIN verifying; each owner
 * recovers by setting a new PIN on the site with their password.
 *
 * In production (NODE_ENV=production) a missing, short or reused value is
 * refused: the bots do not start and the site's PIN routes answer with an
 * error. Elsewhere (local dev, tests) an unset value falls back to a test-only
 * constant, and a value that is set but unusable is still refused.
 *
 * Mirrored for the site in web/lib/pinPepper.ts (test/pinHashDrift.test.js).
 * Problems name variables, never values.
 */

const { SIGNING_KEY_ROLES, normalizeKey } = require('./keyRoles');

const PIN_PEPPER_MIN_LENGTH = 32;

/** Used only outside production when PIN_PEPPER is unset. Never a real value. */
const TEST_PIN_PEPPER = 'flizy-test-pin-pepper-not-for-production-use';

/** Secrets the pepper must not reuse. */
const MUST_DIFFER_FROM = Object.freeze([
  'WALLET_DERIVATION_SECRET',
  'OAUTH_STATE_SECRET',
  'MERCHANT_REFERRAL_HMAC_KEY',
  ...SIGNING_KEY_ROLES,
]);

function isProduction(env) {
  return env.NODE_ENV === 'production';
}

function sameSecret(a, b) {
  if (a === b) return true;
  const ka = normalizeKey(a);
  return ka !== null && ka === normalizeKey(b);
}

/**
 * What is wrong with PIN_PEPPER, one line per problem, names only.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
function pinPepperProblems(env = process.env) {
  const value = String(env.PIN_PEPPER ?? '').trim();
  if (!value) return ['PIN_PEPPER is not set'];
  const problems = [];
  if (value.length < PIN_PEPPER_MIN_LENGTH) problems.push(`PIN_PEPPER is shorter than ${PIN_PEPPER_MIN_LENGTH} characters`);
  for (const name of MUST_DIFFER_FROM) {
    const other = String(env[name] ?? '').trim();
    if (other && sameSecret(value, other)) problems.push(`PIN_PEPPER must not be the same value as ${name}`);
  }
  return problems;
}

/**
 * The pepper to use. Throws (err.securityConfig) when it is unusable: always
 * when set but wrong, and in production when unset.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
function pinPepper(env = process.env) {
  const value = String(env.PIN_PEPPER ?? '').trim();
  if (!value && !isProduction(env)) return TEST_PIN_PEPPER;
  const problems = pinPepperProblems(env);
  if (problems.length === 0) return value;
  const err = new Error(`${problems[0]}. Set PIN_PEPPER (at least ${PIN_PEPPER_MIN_LENGTH} characters, the same value on the bots and the site) and restart.`);
  err.securityConfig = true;
  throw err;
}

/** Boot check: in production, throw unless PIN_PEPPER is usable. */
function assertPinPepper(env = process.env) {
  if (isProduction(env)) pinPepper(env);
}

module.exports = { PIN_PEPPER_MIN_LENGTH, TEST_PIN_PEPPER, MUST_DIFFER_FROM, pinPepperProblems, pinPepper, assertPinPepper };

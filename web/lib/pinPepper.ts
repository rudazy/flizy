/**
 * PIN_PEPPER for the site. Mirror of lib/pinPepper.js; the two are held equal
 * by test/pinHashDrift.test.js.
 *
 * The server-side secret mixed into every v2 unlock PIN hash, never stored in
 * the database, identical on the bots and the site. In production a missing,
 * short or reused value is refused, so the site's PIN routes answer with an
 * error instead of hashing without it. Elsewhere an unset value falls back to
 * a test-only constant. Problems name variables, never values.
 */

import { SIGNING_KEY_ROLES, normalizeKey } from './keyRoles.ts';

type Env = Record<string, string | undefined>;

export const PIN_PEPPER_MIN_LENGTH = 32;

/** Used only outside production when PIN_PEPPER is unset. Never a real value. */
export const TEST_PIN_PEPPER = 'flizy-test-pin-pepper-not-for-production-use';

/** Secrets the pepper must not reuse. */
export const MUST_DIFFER_FROM = Object.freeze([
  'WALLET_DERIVATION_SECRET',
  'OAUTH_STATE_SECRET',
  'MERCHANT_REFERRAL_HMAC_KEY',
  ...SIGNING_KEY_ROLES,
]);

function isProduction(env: Env): boolean {
  return env.NODE_ENV === 'production';
}

function sameSecret(a: string, b: string): boolean {
  if (a === b) return true;
  const ka = normalizeKey(a);
  return ka !== null && ka === normalizeKey(b);
}

/** What is wrong with PIN_PEPPER, one line per problem, names only. */
export function pinPepperProblems(env: Env = process.env): string[] {
  const value = String(env.PIN_PEPPER ?? '').trim();
  if (!value) return ['PIN_PEPPER is not set'];
  const problems: string[] = [];
  if (value.length < PIN_PEPPER_MIN_LENGTH) problems.push(`PIN_PEPPER is shorter than ${PIN_PEPPER_MIN_LENGTH} characters`);
  for (const name of MUST_DIFFER_FROM) {
    const other = String(env[name] ?? '').trim();
    if (other && sameSecret(value, other)) problems.push(`PIN_PEPPER must not be the same value as ${name}`);
  }
  return problems;
}

/** The pepper to use. Throws when it is unusable: always when set but wrong, and in production when unset. */
export function pinPepper(env: Env = process.env): string {
  const value = String(env.PIN_PEPPER ?? '').trim();
  if (!value && !isProduction(env)) return TEST_PIN_PEPPER;
  const problems = pinPepperProblems(env);
  if (problems.length === 0) return value;
  const err = new Error(
    `${problems[0]}. Set PIN_PEPPER (at least ${PIN_PEPPER_MIN_LENGTH} characters, the same value on the bots and the site) and restart.`
  ) as Error & { securityConfig?: boolean };
  err.securityConfig = true;
  throw err;
}

/** In production, throw unless PIN_PEPPER is usable. */
export function assertPinPepper(env: Env = process.env): void {
  if (isProduction(env)) pinPepper(env);
}

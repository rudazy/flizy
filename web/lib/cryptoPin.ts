/**
 * Hashing and checking unlock PINs and passwords, for the site.
 *
 * Two stored formats, both in plain text columns:
 *
 *   v1  "<salt hex>:<hash hex>"                 scrypt(secret), N 2^14, r 8, p 1
 *   v2  "v2$<kind>$<logN>$<salt hex>$<hash hex>"
 *         kind pin  scrypt(HMAC-SHA256(PIN_PEPPER, pin)), N 2^14
 *         kind pw   scrypt(password), N 2^15
 *
 * New hashes are always v2. A v1 hash still verifies, and the caller upgrades
 * it after a successful check (pinNeedsRehash / passwordNeedsRehash, then a
 * compare-and-set write in web/lib/hashUpgrade.ts). logN is stored, so a later
 * cost change needs no new version. The bot's checker (lib/cryptoPin.js) reads
 * the same formats; test/pinHashDrift.test.js pins them to fixed vectors.
 *
 * Asynchronous: scrypt at N 2^15 takes a few hundred milliseconds, and the
 * synchronous form would hold the whole function while it ran.
 *
 * Rolling the site back to a version before v2 existed breaks every login and
 * PIN already upgraded, because the old code cannot read v2. Fix forward.
 */

import crypto from 'crypto';
// Explicit extension: this module is also loaded straight by node --test.
import { pinPepper } from './pinPepper.ts';

type Env = Record<string, string | undefined>;

export const PIN_LOG_N = 14;
export const PASSWORD_LOG_N = 15;
const V1_LOG_N = 14;
/** Stored costs accepted when reading: bounds the memory a bad row could ask for. */
const MIN_LOG_N = 14;
const MAX_LOG_N = 17;
const KEY_LENGTH = 32;
const SALT_BYTES = 16;

type Kind = 'pin' | 'pw';
type Parsed = { version: 1 | 2; kind: Kind | null; logN: number; salt: Buffer; hash: Buffer };

function scrypt(secret: crypto.BinaryLike, salt: Buffer, keylen: number, logN: number): Promise<Buffer> {
  const N = 2 ** logN;
  // scrypt needs 128 * N * r bytes; twice that leaves room. Node's default
  // limit (32 MB) is too small from N 2^15.
  const maxmem = 2 * 128 * N * 8;
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, { N, r: 8, p: 1, maxmem }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function evenHex(s: string): boolean {
  return s.length > 0 && s.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(s);
}

function parse(stored: unknown): Parsed | null {
  const s = String(stored ?? '');
  if (s.startsWith('v2$')) {
    const m = /^v2\$(pin|pw)\$(\d{1,2})\$([0-9a-fA-F]+)\$([0-9a-fA-F]+)$/.exec(s);
    if (!m) return null;
    const logN = Number(m[2]);
    if (logN < MIN_LOG_N || logN > MAX_LOG_N || !evenHex(m[3]) || !evenHex(m[4])) return null;
    return { version: 2, kind: m[1] as Kind, logN, salt: Buffer.from(m[3], 'hex'), hash: Buffer.from(m[4], 'hex') };
  }
  if (!s.includes(':')) return null;
  const parts = s.split(':');
  const saltHex = parts[0];
  const hashHex = parts.slice(1).join(':');
  if (!evenHex(saltHex) || !evenHex(hashHex)) return null;
  return { version: 1, kind: null, logN: V1_LOG_N, salt: Buffer.from(saltHex, 'hex'), hash: Buffer.from(hashHex, 'hex') };
}

function pepperedPin(pin: string, pepper: string): Buffer {
  return crypto.createHmac('sha256', pepper).update(String(pin)).digest();
}

async function matches(secret: crypto.BinaryLike, parsed: Parsed): Promise<boolean> {
  const actual = await scrypt(secret, parsed.salt, parsed.hash.length, parsed.logN);
  return actual.length === parsed.hash.length && crypto.timingSafeEqual(parsed.hash, actual);
}

function format(kind: Kind, logN: number, salt: Buffer, hash: Buffer): string {
  return `v2$${kind}$${logN}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** A new v2 PIN hash. Throws when PIN_PEPPER is unusable (web/lib/pinPepper.ts). */
export async function hashPin(pin: string, env: Env = process.env): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = await scrypt(pepperedPin(pin, pinPepper(env)), salt, KEY_LENGTH, PIN_LOG_N);
  return format('pin', PIN_LOG_N, salt, hash);
}

/** True when pin matches a v1 or v2 PIN hash. Never rejects: anything wrong is false. */
export async function verifyPin(pin: string, stored: string, env: Env = process.env): Promise<boolean> {
  try {
    const parsed = parse(stored);
    if (!parsed || (parsed.version === 2 && parsed.kind !== 'pin')) return false;
    const secret = parsed.version === 1 ? String(pin) : pepperedPin(pin, pinPepper(env));
    return await matches(secret, parsed);
  } catch {
    return false;
  }
}

/** A stored PIN hash that should be rewritten after a successful check. */
export function pinNeedsRehash(stored: string): boolean {
  const parsed = parse(stored);
  return parsed !== null && (parsed.version === 1 || parsed.logN !== PIN_LOG_N);
}

/** A new v2 password hash. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = await scrypt(String(password), salt, KEY_LENGTH, PASSWORD_LOG_N);
  return format('pw', PASSWORD_LOG_N, salt, hash);
}

/**
 * Throwaway scrypt passes that bring a check of cost 2^logN up to a current
 * password check (2^PASSWORD_LOG_N). scrypt's time is linear in N, so a v1
 * check (2^14) plus one 2^14 pass costs what a v2 check (2^15) costs; null
 * (nothing was checked) pays the whole cost. A stored cost at or above the
 * current one needs nothing.
 */
async function padPasswordCost(logN: number | null): Promise<void> {
  let remaining = 2 ** PASSWORD_LOG_N - (logN === null ? 0 : 2 ** logN);
  for (let n = PASSWORD_LOG_N; remaining > 0 && n >= MIN_LOG_N; n -= 1) {
    while (remaining >= 2 ** n) {
      await scrypt('flizy-password-cost-pad', crypto.randomBytes(SALT_BYTES), KEY_LENGTH, n);
      remaining -= 2 ** n;
    }
  }
}

/**
 * True when password matches a v1 or v2 password hash. Never rejects.
 *
 * Every call costs what a current v2 check costs, whatever is stored: an old
 * v1 hash is padded up to it, and a hash that cannot be read pays it in full.
 * The login compares an unknown email against a v2 dummy, so a failed login
 * takes the same time for an unknown email, an account on a v1 hash and one
 * on a v2 hash, and its timing cannot tell which emails have accounts.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  let parsed: Parsed | null = null;
  try {
    parsed = parse(stored);
  } catch {
    parsed = null;
  }
  const usable = parsed !== null && !(parsed.version === 2 && parsed.kind !== 'pw');
  let ok = false;
  try {
    ok = usable && parsed !== null ? await matches(String(password), parsed) : false;
  } catch {
    ok = false;
  }
  try {
    await padPasswordCost(usable && parsed !== null ? parsed.logN : null);
  } catch {
    // The pad only spends time; it never changes the answer.
  }
  return ok;
}

/** A stored password hash that should be rewritten after a successful check. */
export function passwordNeedsRehash(stored: string): boolean {
  const parsed = parse(stored);
  return parsed !== null && (parsed.version === 1 || parsed.logN < PASSWORD_LOG_N);
}

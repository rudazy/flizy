/**
 * One signing key per money role. Site mirror of lib/keyRoles.js; the two are
 * held identical by test/keyRolesDrift.test.js.
 *
 * Each role can move money on its own, so no two may share a key, and every
 * loader of one of these keys calls assertDistinctKeys first. The escrow key
 * derived from PRIVATE_KEY (testnets only) counts as a key in its own right,
 * and an explicit ESCROW_PRIVATE_KEY must not equal it. Errors name the
 * variables, never their values.
 */

import { ethers } from 'ethers';

/** Every env var that holds a money role's private key. */
export const SIGNING_KEY_ROLES = Object.freeze([
  'PRIVATE_KEY',
  'ESCROW_PRIVATE_KEY',
  'CUSTODY_RELAYER_KEY',
  'API_RELAYER_KEY',
  'GAS_TOPUP_PRIVATE_KEY',
  'FAUCET_PRIVATE_KEY',
] as const);

/** Name used for the escrow key derived from PRIVATE_KEY. */
export const DERIVED_ESCROW = 'ESCROW_PRIVATE_KEY (derived from PRIVATE_KEY)';

type Env = Record<string, string | undefined>;

/** Lowercase 64 hex digits without 0x, or null for anything that is not a key (unset, placeholder). */
export function normalizeKey(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  const m = /^(?:0x)?([0-9a-fA-F]{64})$/.exec(value);
  return m ? m[1].toLowerCase() : null;
}

/** The escrow key web/lib/claimPayout.ts derives from the ops key, normalized. */
export function derivedEscrowKey(opsRaw: unknown): string | null {
  const ops = String(opsRaw ?? '');
  if (!ops) return null;
  return normalizeKey(ethers.keccak256(ethers.toUtf8Bytes(`flizy:escrow:v1:${ops}`)));
}

/** Every pair of roles that share a key. Unset and placeholder values are ignored. */
export function keyCollisions(env: Env = process.env): Array<[string, string]> {
  const present: Array<[string, string]> = [];
  for (const name of SIGNING_KEY_ROLES) {
    const key = normalizeKey(env[name]);
    if (key) present.push([name, key]);
  }
  // The derived escrow is a key in its own right when no escrow key is set,
  // and a forbidden value for the escrow key when one is.
  const derived = derivedEscrowKey(env.PRIVATE_KEY);
  if (derived && !normalizeKey(env.ESCROW_PRIVATE_KEY)) present.push([DERIVED_ESCROW, derived]);

  const out: Array<[string, string]> = [];
  for (let i = 0; i < present.length; i += 1) {
    for (let j = i + 1; j < present.length; j += 1) {
      if (present[i][1] === present[j][1]) out.push([present[i][0], present[j][0]]);
    }
  }
  const escrow = normalizeKey(env.ESCROW_PRIVATE_KEY);
  if (escrow && derived && escrow === derived) out.push(['ESCROW_PRIVATE_KEY', DERIVED_ESCROW]);
  return out;
}

/** Throw when any two money roles share a key. Names the first pair, never a value. */
export function assertDistinctKeys(env: Env = process.env): void {
  const [first] = keyCollisions(env);
  if (!first) return;
  const [a, b] = first;
  if (b === DERIVED_ESCROW && a === 'ESCROW_PRIVATE_KEY') {
    throw new Error('ESCROW_PRIVATE_KEY must be independent of PRIVATE_KEY: it is the escrow key derived from it.');
  }
  throw new Error(`${a} must not be the same key as ${b}. Each money role needs its own key.`);
}

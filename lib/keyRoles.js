/**
 * One signing key per money role.
 *
 * Each role below can move money on its own: the ops wallet (gas, infra), the
 * claim escrow (every pending claim), the custody relayer (passkey-permitted
 * chat sends), the API relayer (Pay API payouts), the gas top-up wallet and
 * the testnet faucet. If two roles share a key, stealing one steals both, and
 * a spending cap on one is no cap at all. So no two of them may be the same
 * key, and every loader of one of these keys calls assertDistinctKeys first.
 *
 * The escrow counts in both of its forms. When ESCROW_PRIVATE_KEY is unset the
 * escrow key is derived from the ops key (testnets only, lib/escrowWallet.js),
 * and that derived key must not be reused as another role either. When it is
 * set, it must not equal the derived key: an escrow key anyone can recompute
 * from PRIVATE_KEY is not independent of it.
 *
 * Errors name the variables, never their values.
 *
 * Mirrored for the site in web/lib/keyRoles.ts (test/keyRolesDrift.test.js).
 */

const { ethers } = require('ethers');

/** Every env var that holds a money role's private key. */
const SIGNING_KEY_ROLES = Object.freeze([
  'PRIVATE_KEY',
  'ESCROW_PRIVATE_KEY',
  'CUSTODY_RELAYER_KEY',
  'API_RELAYER_KEY',
  'GAS_TOPUP_PRIVATE_KEY',
  'FAUCET_PRIVATE_KEY',
]);

/** Name used for the escrow key derived from PRIVATE_KEY. */
const DERIVED_ESCROW = 'ESCROW_PRIVATE_KEY (derived from PRIVATE_KEY)';

/** Lowercase 64 hex digits without 0x, or null for anything that is not a key (unset, placeholder). */
function normalizeKey(raw) {
  const value = String(raw ?? '').trim();
  const m = /^(?:0x)?([0-9a-fA-F]{64})$/.exec(value);
  return m ? m[1].toLowerCase() : null;
}

/** The escrow key lib/escrowWallet.js derives from the ops key, normalized. */
function derivedEscrowKey(opsRaw) {
  const ops = String(opsRaw ?? '');
  if (!ops) return null;
  return normalizeKey(ethers.keccak256(ethers.toUtf8Bytes(`flizy:escrow:v1:${ops}`)));
}

/**
 * Every pair of roles that share a key, as [name, name]. Unset and
 * placeholder values are ignored.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {Array<[string, string]>}
 */
function keyCollisions(env = process.env) {
  const present = [];
  for (const name of SIGNING_KEY_ROLES) {
    const key = normalizeKey(env[name]);
    if (key) present.push([name, key]);
  }
  // The derived escrow is a key in its own right when no escrow key is set,
  // and a forbidden value for the escrow key when one is.
  const derived = derivedEscrowKey(env.PRIVATE_KEY);
  if (derived && !normalizeKey(env.ESCROW_PRIVATE_KEY)) present.push([DERIVED_ESCROW, derived]);

  const out = [];
  for (let i = 0; i < present.length; i += 1) {
    for (let j = i + 1; j < present.length; j += 1) {
      if (present[i][1] === present[j][1]) out.push([present[i][0], present[j][0]]);
    }
  }
  const escrow = normalizeKey(env.ESCROW_PRIVATE_KEY);
  if (escrow && derived && escrow === derived) out.push(['ESCROW_PRIVATE_KEY', DERIVED_ESCROW]);
  return out;
}

/**
 * Throw when any two money roles share a key. The message names the first
 * colliding pair and never a value.
 *
 * @param {Record<string, string | undefined>} [env]
 */
function assertDistinctKeys(env = process.env) {
  const [first] = keyCollisions(env);
  if (!first) return;
  const [a, b] = first;
  if (b === DERIVED_ESCROW && a === 'ESCROW_PRIVATE_KEY') {
    throw new Error('ESCROW_PRIVATE_KEY must be independent of PRIVATE_KEY: it is the escrow key derived from it.');
  }
  throw new Error(`${a} must not be the same key as ${b}. Each money role needs its own key.`);
}

module.exports = { SIGNING_KEY_ROLES, DERIVED_ESCROW, normalizeKey, derivedEscrowKey, keyCollisions, assertDistinctKeys };

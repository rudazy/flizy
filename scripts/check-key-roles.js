/**
 * Check that no two money roles share a signing key, before deploying the
 * code that refuses to start when they do (lib/keyRoles.js).
 *
 * Read only. It parses one env file, compares the keys, and prints variable
 * NAMES only: which roles are set, and which pairs collide. It never prints a
 * value or an address, and it makes no network call.
 *
 * CMD (this machine):
 *   set FLIZY_ALLOW_PROD_ENV=1&& node scripts\check-key-roles.js
 *   node scripts\check-key-roles.js --env-file path\to\file.env
 *
 * VPS:
 *   cd /opt/flizy && FLIZY_ALLOW_PROD_ENV=1 node scripts/check-key-roles.js
 *
 * Vercel: pull the production variables to a file outside the repo, check it,
 * then delete it:
 *   vercel env pull C:\temp\vercel-prod.env --environment=production
 *   node scripts\check-key-roles.js --env-file C:\temp\vercel-prod.env
 *
 * Exit code 0 when every role has its own key, 1 when any pair collides,
 * 2 when the file cannot be read.
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const { ROOT_ENV, assertEnvFileAllowed } = require('../lib/prodEnvGuard');
const { SIGNING_KEY_ROLES, normalizeKey, keyCollisions } = require('../lib/keyRoles');

function envFileArg(argv) {
  const i = argv.indexOf('--env-file');
  if (i === -1) return ROOT_ENV;
  const value = argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error('--env-file needs a path');
  return path.resolve(value);
}

/**
 * The report for one parsed env. Pure, so it can be tested without a file.
 * @param {Record<string, string>} env
 * @returns {{ lines: string[], ok: boolean }}
 */
function report(env) {
  const set = SIGNING_KEY_ROLES.filter((name) => normalizeKey(env[name]));
  const unset = SIGNING_KEY_ROLES.filter((name) => !normalizeKey(env[name]));
  const lines = [];
  lines.push(`Signing key roles set (${set.length}): ${set.join(', ') || 'none'}`);
  if (unset.length) lines.push(`Not set or not a key: ${unset.join(', ')}`);
  if (!normalizeKey(env.ESCROW_PRIVATE_KEY) && normalizeKey(env.PRIVATE_KEY)) {
    lines.push('ESCROW_PRIVATE_KEY is not set: the escrow key is derived from PRIVATE_KEY (allowed on testnet only).');
  }
  const collisions = keyCollisions(env);
  if (collisions.length === 0) {
    lines.push('All distinct: no two roles share a key.');
  } else {
    for (const [a, b] of collisions) lines.push(`SHARED KEY: ${a} and ${b}`);
    lines.push('Give each listed role its own key before deploying; the bots and site refuse to load a shared key.');
  }
  return { lines, ok: collisions.length === 0 };
}

function main() {
  let file;
  let parsed;
  try {
    file = envFileArg(process.argv.slice(2));
    assertEnvFileAllowed(file, 'check-key-roles.js');
    parsed = dotenv.parse(fs.readFileSync(file));
  } catch (err) {
    // The message names the file or the flag, never a value.
    console.error(err.message);
    process.exit(2);
  }
  console.log(`Checked: ${path.basename(file)}`);
  const { lines, ok } = report(parsed);
  for (const line of lines) console.log(line);
  process.exit(ok ? 0 : 1);
}

// require.main is unreliable on Windows; compare the entry path instead.
const isMain = path.resolve(process.argv[1] || '') === __filename;
if (isMain) main();

module.exports = { report, envFileArg };

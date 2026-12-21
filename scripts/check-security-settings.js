/**
 * Check whether the bots would start in production with this env file.
 *
 * In production (NODE_ENV=production, which every systemd unit sets) the bots
 * refuse to start while REQUIRE_UNLOCK or ENFORCE_TRUSTED is off, unless
 * ALLOW_WEAK_SECURITY_SETTINGS=1 (lib/securityConfig.js). Run this after
 * pulling and before restarting the bots.
 *
 * Read only. It parses one env file, reads the two switches the same way the
 * bots do, and prints each switch as on or off. It never prints a value and
 * makes no network call.
 *
 * VPS:
 *   cd /opt/flizy && FLIZY_ALLOW_PROD_ENV=1 node scripts/check-security-settings.js
 * Another file:
 *   node scripts/check-security-settings.js --env-file path/to/file.env
 *
 * Exit code 0 when the bots would start, 1 when they would refuse, 2 when the
 * file cannot be read.
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const { ROOT_ENV, assertEnvFileAllowed } = require('../lib/prodEnvGuard');
const { WEAK_SETTINGS_OVERRIDE, switchesFromEnv, switchesOff, weakSettingsAllowed } = require('../lib/securityConfig');

function envFileArg(argv) {
  const i = argv.indexOf('--env-file');
  if (i === -1) return ROOT_ENV;
  const value = argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error('--env-file needs a path');
  return path.resolve(value);
}

/**
 * The report for one parsed env, as production would read it. Pure.
 * @param {Record<string, string>} env
 * @returns {{ lines: string[], ok: boolean }}
 */
function report(env) {
  const cfg = switchesFromEnv(env);
  const off = switchesOff(cfg);
  const override = weakSettingsAllowed(env);
  const lines = [
    `REQUIRE_UNLOCK: ${cfg.requireUnlock ? 'on' : 'off'}`,
    `ENFORCE_TRUSTED: ${cfg.enforceTrusted ? 'on' : 'off'}`,
    `${WEAK_SETTINGS_OVERRIDE}: ${override ? 'set' : 'not set'}`,
  ];
  if (!off.length) {
    lines.push('PASS: the bots would start in production.');
    return { lines, ok: true };
  }
  if (override) {
    lines.push(`PASS WITH OVERRIDE: the bots would start in production with ${off.join(' and ')} off.`);
    return { lines, ok: true };
  }
  lines.push(`FAIL: the bots would refuse to start in production because ${off.join(' and ')} ${off.length > 1 ? 'are' : 'is'} off.`);
  lines.push(`Turn ${off.length > 1 ? 'them' : 'it'} back on in the env file before restarting the bots.`);
  return { lines, ok: false };
}

function main() {
  let file;
  let parsed;
  try {
    file = envFileArg(process.argv.slice(2));
    assertEnvFileAllowed(file, 'check-security-settings.js');
    parsed = dotenv.parse(fs.readFileSync(file));
  } catch (err) {
    // The message names the file or the flag, never a value.
    console.error(err.message);
    process.exit(2);
  }
  console.log(`Checked: ${path.basename(file)} (as production)`);
  const { lines, ok } = report(parsed);
  for (const line of lines) console.log(line);
  process.exit(ok ? 0 : 1);
}

// require.main is unreliable on Windows; compare the entry path instead.
const isMain = path.resolve(process.argv[1] || '') === __filename;
if (isMain) main();

module.exports = { report, envFileArg };

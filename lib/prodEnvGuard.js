/**
 * The root .env holds production values. Tests and scripts do not read it
 * unless FLIZY_ALLOW_PROD_ENV=1 is set for that run.
 *
 *   tests     under node --test (NODE_TEST_CONTEXT is set), lib/envFile.js
 *             and the site's server-side env loading skip the root .env, so a
 *             test runs on what it sets itself and can never reach production.
 *   scripts   a script that reads the root .env calls loadRootEnvForScript or
 *             assertEnvFileAllowed, which throw without the flag. Dev work
 *             uses .env.dev (FLIZY_ENV=dev, scripts/devDbTarget.js).
 *
 * The bots on the VPS (index.js, telegram.js, discord-bot.js) and the site's
 * own build and runtime are not affected: production runs on that file.
 *
 * In CMD, with no space before &&:  set FLIZY_ALLOW_PROD_ENV=1&& node scripts\<name>.js
 */

const path = require('path');

const ROOT = path.join(__dirname, '..');
const ROOT_ENV = path.join(ROOT, '.env');
const PROD_ENV_FLAG = 'FLIZY_ALLOW_PROD_ENV';

/** The flag is set for this run. */
function prodEnvAllowed(env = process.env) {
  return String(env[PROD_ENV_FLAG] ?? '').trim() === '1';
}

/** Running under node --test. */
function underTest(env = process.env) {
  return Boolean(env.NODE_TEST_CONTEXT);
}

/** Skip the root .env here: under test, without the flag. */
function skipRootEnvForTests(env = process.env) {
  return underTest(env) && !prodEnvAllowed(env);
}

function refusal(who) {
  return (
    `${who} would read the root .env, which holds production values. Refused.\n` +
    `To run it against production on purpose, set ${PROD_ENV_FLAG}=1 for this run ` +
    `(CMD: set ${PROD_ENV_FLAG}=1&& node ...). For dev, use .env.dev.`
  );
}

/** Throw unless the flag is set, when file is the root .env. */
function assertEnvFileAllowed(file, who, env = process.env) {
  // Windows paths are not case sensitive, so .ENV is the same file there.
  const same = (x, y) => (process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (same(path.resolve(String(file)), ROOT_ENV) && !prodEnvAllowed(env)) throw new Error(refusal(who));
}

/** A script's dotenv.config() for the root .env: only with the flag. */
function loadRootEnvForScript(who, options = {}) {
  assertEnvFileAllowed(ROOT_ENV, who);
  require('dotenv').config({ ...options, path: ROOT_ENV });
}

module.exports = { PROD_ENV_FLAG, ROOT_ENV, prodEnvAllowed, underTest, skipRootEnvForTests, assertEnvFileAllowed, loadRootEnvForScript };

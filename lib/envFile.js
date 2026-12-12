/**
 * Which env file a process runs on.
 *
 *   FLIZY_ENV unset   the root .env, exactly as before (dotenv's default: .env
 *                     in the working directory). Production runs this way.
 *                     Under node --test it is not read unless
 *                     FLIZY_ALLOW_PROD_ENV=1 (lib/prodEnvGuard.js): a test
 *                     runs on what it sets itself.
 *   FLIZY_ENV=dev     .env.dev at the repo root, and nothing else. The root .env
 *                     holds production values and is never read into this
 *                     process, so a key missing from .env.dev stays missing and
 *                     fails at boot instead of quietly coming from production.
 *   anything else     refused, so a typo cannot fall through to production.
 *
 * In dev the file must pass the dev database guard (scripts/devDbTarget.js),
 * the same check the dev migration tools use: SUPABASE_URL and
 * DEV_SUPABASE_REF must name the same project, and that project must not be
 * listed in BLOCKED_SUPABASE_REFS.
 *
 * An empty line (KEY=) counts as unset, so the code's own default applies. An
 * empty ENFORCE_TRUSTED= therefore keeps the trusted list on rather than
 * passing an empty string through.
 *
 * lib/sentry and lib/runtime call loadEnv(), which runs once per process, so
 * discord-bot.js (which calls it first) and index.js load through it.
 * telegram.js still reads .env itself before them, so under FLIZY_ENV=dev the
 * check for already-loaded production values refuses it. assertDevEnvIntact()
 * lets an entrypoint confirm, after all its modules are loaded, that nothing
 * has replaced a dev value since.
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { resolveDevTarget } = require('../scripts/devDbTarget');
const { skipRootEnvForTests } = require('./prodEnvGuard');

const ROOT = path.join(__dirname, '..');

function readEnvFile(file) {
  return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : null;
}

/**
 * The values to set for FLIZY_ENV=dev. Pure: takes parsed files, throws if
 * running on them would be unsafe.
 *
 * @param {Record<string, string> | null} dev    parsed .env.dev
 * @param {Array<Record<string, string>>} prods  parsed production .env files
 * @param {Record<string, string | undefined>} current  the process environment
 */
function devEnvValues(dev, prods, current) {
  if (!dev) {
    throw new Error('FLIZY_ENV=dev, but .env.dev was not found. Copy .env.dev.example to .env.dev and fill it in.');
  }
  const target = resolveDevTarget(dev);

  // Something in this process read the production .env before the env file was
  // chosen: a value it holds is already set, and .env.dev would not replace it.
  const leaked = new Set();
  for (const prod of prods) {
    for (const [key, value] of Object.entries(prod)) {
      if (value !== '' && !dev[key] && current[key] === value) leaked.add(key);
    }
  }
  if (leaked.size > 0) {
    throw new Error(
      `FLIZY_ENV=dev, but production values are already loaded: ${[...leaked].join(', ')}.\n` +
        'Something read the root .env before this process chose its env file. Refusing to start.'
    );
  }

  const values = {};
  for (const [key, value] of Object.entries(dev)) {
    if (value !== '') values[key] = value;
  }
  return { ref: target.ref, values };
}

let loaded = null;

/**
 * Load this process's env file once. Returns { mode: 'prod' },
 * { mode: 'dev', ref }, or { mode: 'test' } (nothing read, under node --test). Throws on an unknown FLIZY_ENV or an unsafe .env.dev.
 */
function loadEnv() {
  if (loaded) return loaded.result;
  const mode = String(process.env.FLIZY_ENV || '').trim();

  if (mode === '' && skipRootEnvForTests()) {
    loaded = { result: { mode: 'test' }, values: null };
    return loaded.result;
  }
  if (mode === '') {
    dotenv.config();
    loaded = { result: { mode: 'prod' }, values: null };
    return loaded.result;
  }
  if (mode !== 'dev') {
    throw new Error(`FLIZY_ENV must be unset or "dev", not "${mode}".`);
  }

  const prodFiles = [...new Set([path.resolve('.env'), path.join(ROOT, '.env')])];
  const prods = prodFiles.map(readEnvFile).filter(Boolean);
  const { ref, values } = devEnvValues(readEnvFile(path.join(ROOT, '.env.dev')), prods, process.env);
  // Overrides: in dev, .env.dev beats anything already in the environment.
  Object.assign(process.env, values);
  loaded = { result: { mode: 'dev', ref }, values };
  return loaded.result;
}

/**
 * In dev, throw if any value loaded from .env.dev has since been replaced or
 * removed. A no-op in production.
 */
function assertDevEnvIntact() {
  if (!loaded || !loaded.values) return;
  const changed = Object.keys(loaded.values).filter((key) => process.env[key] !== loaded.values[key]);
  if (changed.length > 0) {
    throw new Error(`FLIZY_ENV=dev, but these values changed after .env.dev was loaded: ${changed.join(', ')}. Refusing to start.`);
  }
}

module.exports = { loadEnv, assertDevEnvIntact, devEnvValues };

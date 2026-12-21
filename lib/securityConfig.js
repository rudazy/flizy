/**
 * Boot check of the switches that keep chat money safe.
 *
 * Each of these is one line in the bot's .env, and each turns a protection off
 * without any other sign: REQUIRE_UNLOCK=false skips the PIN unlock before
 * chat moves money, ENFORCE_TRUSTED=false skips the trusted list. REQUIRE_UNLOCK
 * sat at false on the production host with nothing noticing, because nothing
 * was looking. A missing SECURITY_MAIL_SECRET is the same kind of silence: the
 * owner is no longer emailed when a chat is linked or unlinked.
 *
 * Outside production the bot still starts and only warns. In production the
 * finding goes to Sentry under alert=schema_exposure, the tag the existing
 * alert rule listens on, and then the bot refuses to start while REQUIRE_UNLOCK
 * or ENFORCE_TRUSTED is off (assertSecuritySwitchesOn), unless
 * ALLOW_WEAK_SECURITY_SETTINGS=1 is set on purpose. A missing
 * SECURITY_MAIL_SECRET stays a warning. scripts/check-security-settings.js
 * shows whether an env file would pass, before a deploy.
 */

const { config } = require('./config');

/**
 * @param {{ requireUnlock: boolean, enforceTrusted: boolean }} [cfg]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]} one line per switch that is off
 */
function unsafeSecuritySettings(cfg = config, env = process.env) {
  const problems = [];
  if (!cfg.requireUnlock) {
    problems.push('REQUIRE_UNLOCK is off: chat moves money without a PIN unlock.');
  }
  if (!cfg.enforceTrusted) {
    problems.push('ENFORCE_TRUSTED is off: chat sends to addresses skip the trusted list.');
  }
  if (!String(env.SECURITY_MAIL_SECRET || '').trim()) {
    problems.push('SECURITY_MAIL_SECRET is not set: owners are not emailed when a chat is linked or unlinked.');
  }
  return problems;
}

/**
 * Settings that no longer do anything.
 * Admin is accounts.is_admin only. The flizy prefix is optional on every channel.
 */
const RETIRED = {
  ADMIN_PHONES: 'it grants nothing now',
  ADMIN_SETUP_SECRET: 'it grants nothing now',
  REQUIRE_FLIZY_PREFIX: 'a command works with or without a leading flizy, and this line does nothing',
};

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]} one line per retired setting still present
 */
function retiredSettings(env = process.env) {
  return Object.entries(RETIRED)
    .filter(([name]) => String(env[name] || '').trim())
    .map(([name, why]) => `${name} is set but retired: ${why}. Remove it from the bot .env.`);
}

/**
 * Log what is off, and report it when running in production. A retired
 * setting is only logged: it can no longer grant anything, so it is clutter
 * to clean up, not an alert.
 *
 * @param {{ service: string, warn: Function, report: Function, cfg?: object, env?: NodeJS.ProcessEnv }} deps
 * @returns {boolean} whether anything was off
 */
function checkSecuritySettings({ service, warn, report, cfg = config, env = process.env }) {
  for (const line of retiredSettings(env)) warn(`[config] ${line}`);
  const problems = unsafeSecuritySettings(cfg, env);
  if (!problems.length) return false;
  const message = [
    `SECURITY CONFIG: ${service} started with protections off.`,
    ...problems.map((p) => `  - ${p}`),
    'Fix the bot .env and restart.',
  ].join('\n');
  warn(`\n${message}\n`);
  if (env.NODE_ENV === 'production') report(message);
  return true;
}

/** The override that lets production start with a protection off. */
const WEAK_SETTINGS_OVERRIDE = 'ALLOW_WEAK_SECURITY_SETTINGS';

/**
 * The two switches as lib/config.js reads them: unset or empty means on, and
 * only the value false (any case) turns one off.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ requireUnlock: boolean, enforceTrusted: boolean }}
 */
function switchesFromEnv(env) {
  const on = (key) => {
    const v = env[key];
    if (v === undefined || v === null || v === '') return true;
    return String(v).toLowerCase() !== 'false';
  };
  return { requireUnlock: on('REQUIRE_UNLOCK'), enforceTrusted: on('ENFORCE_TRUSTED') };
}

/** Names of the switches that refuse a production start. */
function switchesOff(cfg) {
  const off = [];
  if (!cfg.requireUnlock) off.push('REQUIRE_UNLOCK');
  if (!cfg.enforceTrusted) off.push('ENFORCE_TRUSTED');
  return off;
}

/** The override is set on purpose. */
function weakSettingsAllowed(env) {
  return String(env[WEAK_SETTINGS_OVERRIDE] ?? '').trim() === '1';
}

/**
 * In production, refuse to start while REQUIRE_UNLOCK or ENFORCE_TRUSTED is
 * off, unless ALLOW_WEAK_SECURITY_SETTINGS=1. Runs after checkSecuritySettings,
 * so the finding is logged and reported first. Outside production it does
 * nothing. The message names the switches, never a value.
 *
 * @param {{ cfg?: object, env?: NodeJS.ProcessEnv, warn?: Function }} [deps]
 */
function assertSecuritySwitchesOn({ cfg = config, env = process.env, warn = () => {} } = {}) {
  if (env.NODE_ENV !== 'production') return;
  const off = switchesOff(cfg);
  if (!off.length) return;
  const names = off.join(' and ');
  if (weakSettingsAllowed(env)) {
    warn(`[config] ${WEAK_SETTINGS_OVERRIDE}=1: starting in production with ${names} off.`);
    return;
  }
  const err = new Error(
    `Refusing to start in production: ${names} ${off.length > 1 ? 'are' : 'is'} off. ` +
      `Turn ${off.length > 1 ? 'them' : 'it'} back on in the bot .env, or set ${WEAK_SETTINGS_OVERRIDE}=1 to start anyway.`
  );
  err.securityConfig = true;
  throw err;
}

module.exports = {
  WEAK_SETTINGS_OVERRIDE,
  unsafeSecuritySettings,
  retiredSettings,
  checkSecuritySettings,
  switchesFromEnv,
  switchesOff,
  weakSettingsAllowed,
  assertSecuritySwitchesOn,
};

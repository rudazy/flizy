/**
 * In production the bots refuse to start while REQUIRE_UNLOCK or
 * ENFORCE_TRUSTED is off, unless ALLOW_WEAK_SECURITY_SETTINGS=1
 * (lib/securityConfig.js). Development and tests keep the old behaviour: warn
 * and start. scripts/check-security-settings.js reports the same verdict
 * for an env file.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  assertSecuritySwitchesOn,
  switchesFromEnv,
  switchesOff,
  WEAK_SETTINGS_OVERRIDE,
} = require('../lib/securityConfig');
const { report } = require('../scripts/check-security-settings');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ON = { requireUnlock: true, enforceTrusted: true };
const PROD = { NODE_ENV: 'production' };

describe('production refusal', () => {
  it('refuses with REQUIRE_UNLOCK off, naming the switch and the override', () => {
    assert.throws(
      () => assertSecuritySwitchesOn({ cfg: { ...ON, requireUnlock: false }, env: PROD }),
      (err) => err.securityConfig === true && /^Refusing to start in production: REQUIRE_UNLOCK is off\./.test(err.message) && /ALLOW_WEAK_SECURITY_SETTINGS=1/.test(err.message)
    );
  });

  it('refuses with ENFORCE_TRUSTED off, and names both when both are off', () => {
    assert.throws(() => assertSecuritySwitchesOn({ cfg: { ...ON, enforceTrusted: false }, env: PROD }), /ENFORCE_TRUSTED is off/);
    assert.throws(
      () => assertSecuritySwitchesOn({ cfg: { requireUnlock: false, enforceTrusted: false }, env: PROD }),
      /REQUIRE_UNLOCK and ENFORCE_TRUSTED are off\. Turn them back on/
    );
  });

  it('starts in production with both switches on', () => {
    assert.doesNotThrow(() => assertSecuritySwitchesOn({ cfg: ON, env: PROD }));
  });

  it('the override lets production start, and says so once', () => {
    const warned = [];
    assert.doesNotThrow(() =>
      assertSecuritySwitchesOn({ cfg: { ...ON, requireUnlock: false }, env: { ...PROD, [WEAK_SETTINGS_OVERRIDE]: '1' }, warn: (m) => warned.push(m) })
    );
    assert.deepEqual(warned, ['[config] ALLOW_WEAK_SECURITY_SETTINGS=1: starting in production with REQUIRE_UNLOCK off.']);
  });

  it('only the value 1 is the override', () => {
    for (const v of ['0', 'true', 'yes', '']) {
      assert.throws(() => assertSecuritySwitchesOn({ cfg: { ...ON, enforceTrusted: false }, env: { ...PROD, [WEAK_SETTINGS_OVERRIDE]: v } }), /Refusing/, v);
    }
  });

  it('development and tests are unaffected: no refusal outside NODE_ENV=production', () => {
    for (const env of [{}, { NODE_ENV: 'development' }, { NODE_ENV: 'test' }]) {
      assert.doesNotThrow(() => assertSecuritySwitchesOn({ cfg: { requireUnlock: false, enforceTrusted: false }, env }));
    }
  });
});

describe('reading the switches', () => {
  it('matches lib/config.js: unset or empty is on, only false (any case) is off', () => {
    assert.deepEqual(switchesFromEnv({}), ON);
    assert.deepEqual(switchesFromEnv({ REQUIRE_UNLOCK: '', ENFORCE_TRUSTED: '' }), ON);
    assert.deepEqual(switchesFromEnv({ REQUIRE_UNLOCK: 'FALSE', ENFORCE_TRUSTED: 'false' }), { requireUnlock: false, enforceTrusted: false });
    assert.deepEqual(switchesFromEnv({ REQUIRE_UNLOCK: '0', ENFORCE_TRUSTED: 'no' }), ON);
    assert.deepEqual(switchesOff({ requireUnlock: false, enforceTrusted: true }), ['REQUIRE_UNLOCK']);
  });

  it('agrees with lib/config.js as the bots actually load it', () => {
    const cases = [{}, { REQUIRE_UNLOCK: 'false' }, { ENFORCE_TRUSTED: 'False' }, { REQUIRE_UNLOCK: '0', ENFORCE_TRUSTED: 'off' }, { REQUIRE_UNLOCK: ' false' }];
    for (const env of cases) {
      const code = `const { config } = require(${JSON.stringify(path.join(ROOT, 'lib', 'config.js'))}); console.log(JSON.stringify({ requireUnlock: config.requireUnlock, enforceTrusted: config.enforceTrusted }));`;
      const out = spawnSync(process.execPath, ['-e', code], {
        cwd: ROOT,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_TEST_CONTEXT: 'child-v8', ...env },
        encoding: 'utf8',
      });
      assert.equal(out.status, 0, out.stderr);
      assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), switchesFromEnv(env), JSON.stringify(env));
    }
  });
});

describe('wiring', () => {
  it('runtime refuses right after the existing check, which still reports first', () => {
    const src = read('lib/runtime.js');
    const check = src.indexOf('checkSecuritySettings({ service, warn: console.error, report: reportSecurityConfig });');
    const refuse = src.indexOf('assertSecuritySwitchesOn({ warn: console.error });');
    assert.ok(check > 0 && refuse > check);
  });

  it('each bot prints the refusal as an instruction, without a stack trace', () => {
    for (const file of ['index.js', 'telegram.js', 'discord-bot.js']) {
      assert.match(read(file), /if \(err && \(err\.schemaGuard \|\| err\.securityConfig\)\) \{\n\s+\/\/ Operator instruction, not a crash\./, file);
    }
  });
});

describe('scripts/check-security-settings.js', () => {
  it('passes with both switches on', () => {
    const { lines, ok } = report({});
    assert.equal(ok, true);
    assert.deepEqual(lines, ['REQUIRE_UNLOCK: on', 'ENFORCE_TRUSTED: on', 'ALLOW_WEAK_SECURITY_SETTINGS: not set', 'PASS: the bots would start in production.']);
  });

  it('fails with a switch off, and passes with the override', () => {
    const off = report({ ENFORCE_TRUSTED: 'false' });
    assert.equal(off.ok, false);
    assert.match(off.lines.join('\n'), /FAIL: the bots would refuse to start in production because ENFORCE_TRUSTED is off\./);
    const allowed = report({ ENFORCE_TRUSTED: 'false', ALLOW_WEAK_SECURITY_SETTINGS: '1' });
    assert.equal(allowed.ok, true);
    assert.match(allowed.lines.join('\n'), /PASS WITH OVERRIDE/);
  });

  it('prints switch states, never other values', () => {
    const text = report({ REQUIRE_UNLOCK: 'false', SECRET_THING: 'super-secret-value', PRIVATE_KEY: '0xabc' }).lines.join('\n');
    assert.doesNotMatch(text, /super-secret-value|0xabc|SECRET_THING|PRIVATE_KEY/);
  });

  it('refuses to read the root .env without the flag', () => {
    const out = spawnSync(process.execPath, ['scripts/check-security-settings.js'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      encoding: 'utf8',
    });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /would read the root \.env, which holds production values\. Refused\./);
  });
});

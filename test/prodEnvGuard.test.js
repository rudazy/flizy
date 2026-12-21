/**
 * The root .env holds production values: tests and scripts do not read it
 * without FLIZY_ALLOW_PROD_ENV=1 (lib/prodEnvGuard.js, lib/envFile.js,
 * web/lib/supabase.ts, web/lib/server.ts, and every script that read it).
 *
 * Nothing here reads the root .env: the guard is checked on paths and in a
 * child process that would fail loudly if a production value appeared.
 *
 * Run: node --test test/prodEnvGuard.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const G = require('../lib/prodEnvGuard');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('the production env guard', () => {
  it('the flag is FLIZY_ALLOW_PROD_ENV=1, and nothing else turns it on', () => {
    assert.equal(G.prodEnvAllowed({ FLIZY_ALLOW_PROD_ENV: '1' }), true);
    assert.equal(G.prodEnvAllowed({ FLIZY_ALLOW_PROD_ENV: '1 ' }), true, 'CMD leaves a trailing space');
    for (const v of [undefined, '', '0', 'true', 'yes']) assert.equal(G.prodEnvAllowed({ FLIZY_ALLOW_PROD_ENV: v }), false, String(v));
  });

  it('a script naming the root .env is refused without the flag, in any spelling', () => {
    for (const file of [G.ROOT_ENV, path.join(ROOT, '.', '.env'), ...(process.platform === 'win32' ? [G.ROOT_ENV.toUpperCase()] : [])]) {
      assert.throws(() => G.assertEnvFileAllowed(file, 'some-script.js', {}), /would read the root \.env, which holds production values/, file);
    }
    assert.doesNotThrow(() => G.assertEnvFileAllowed(G.ROOT_ENV, 'some-script.js', { FLIZY_ALLOW_PROD_ENV: '1' }));
    assert.doesNotThrow(() => G.assertEnvFileAllowed(path.join(ROOT, '.env.dev'), 'some-script.js', {}));
  });

  it('under node --test, loadEnv reads nothing unless the flag is set', () => {
    const run = (extra) =>
      spawnSync(process.execPath, ['-e', "const r = require('./lib/envFile').loadEnv(); console.log(JSON.stringify({ r, url: process.env.SUPABASE_URL || null }))"], {
        cwd: ROOT,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_TEST_CONTEXT: 'child-v8', ...extra },
        encoding: 'utf8',
      });
    const out = run({});
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), { r: { mode: 'test' }, url: null });
    assert.equal(G.skipRootEnvForTests({ NODE_TEST_CONTEXT: 'child-v8', FLIZY_ALLOW_PROD_ENV: '1' }), false, 'the flag lets a test read it on purpose');
    assert.equal(G.skipRootEnvForTests({}), false, 'outside tests the bots read it as before');
  });

  it('no script under scripts/ reads the root .env except through the guard', () => {
    const offenders = [];
    for (const name of fs.readdirSync(path.join(ROOT, 'scripts'))) {
      if (!/\.(c|m)?js$/.test(name)) continue;
      const src = read(`scripts/${name}`);
      if (/require\('dotenv'\)\.config\(/.test(src) || /dotenv\.config\(/.test(src)) offenders.push(name);
      if (/dotenv\.parse\(readFileSync\(path\.resolve\(envFile\)\)\)/.test(src) && !/assertEnvFileAllowed\(envFile/.test(src)) offenders.push(name);
    }
    assert.deepEqual(offenders, []);
    assert.match(read('scripts/create-link.js'), /require\('\.\.\/lib\/prodEnvGuard'\)\.loadRootEnvForScript\('create-link\.js'\);/);
  });

  it('the site skips its env files under node --test without the flag', () => {
    for (const rel of ['web/lib/supabase.ts', 'web/lib/server.ts']) {
      const src = read(rel);
      assert.match(src, /const skipEnvFiles = Boolean\(process\.env\.NODE_TEST_CONTEXT\) && String\(process\.env\.FLIZY_ALLOW_PROD_ENV \?\? ''\)\.trim\(\) !== '1';/, rel);
      // The root .env (production values) is read only with the flag, in or out of tests.
      assert.match(src, /const readRootEnv = String\(process\.env\.FLIZY_ALLOW_PROD_ENV \?\? ''\)\.trim\(\) === '1';/, rel);
      assert.match(src, /if \(!skipEnvFiles\) \{\n  if \(readRootEnv\) loadEnv\(\{ path: path\.join\(process\.cwd\(\), '\.\.', '\.env'\) \}\);/, rel);
      assert.equal(src.split("path.join(process.cwd(), '..', '.env')").length - 1, 1, `${rel}: one root .env load, behind the flag`);
    }
  });

  it('a script run without the flag stops before reading anything', () => {
    const out = spawnSync(process.execPath, ['scripts/create-link.js'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      encoding: 'utf8',
    });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /would read the root \.env, which holds production values\. Refused\./);
  });
});

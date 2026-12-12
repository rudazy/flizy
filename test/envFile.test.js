/**
 * Choosing the env file (lib/envFile.js).
 *
 * Covers: FLIZY_ENV=dev reads .env.dev only and runs the dev database guard on
 * it; it refuses when production values are already loaded; empty lines count
 * as unset; it refuses an unknown FLIZY_ENV; production keeps reading .env; a
 * dev value replaced after loading stops the bot; and every loader in the
 * Discord bot's path goes through lib/envFile.
 *
 * Real processes in a temporary folder, so the repo's own .env files are never
 * read. Run: node --test test/envFile.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { devEnvValues } = require('../lib/envFile');

const DEV_REF = 'devprojectref000000a';
const PROD_REF = 'prodprojectref00000b';
const dev = (extra = {}) => ({
  DEV_SUPABASE_REF: DEV_REF,
  SUPABASE_URL: `https://${DEV_REF}.supabase.co`,
  SUPABASE_DB_PASSWORD: 'dev-password',
  ...extra,
});

describe('devEnvValues', () => {
  it('takes .env.dev values once the guard passes', () => {
    const { ref, values } = devEnvValues(dev({ SUPABASE_KEY: 'dev-key' }), [], {});
    assert.equal(ref, DEV_REF);
    assert.equal(values.SUPABASE_KEY, 'dev-key');
    assert.equal(values.SUPABASE_URL, `https://${DEV_REF}.supabase.co`);
  });

  it('runs the dev database guard', () => {
    assert.throws(() => devEnvValues(dev({ SUPABASE_URL: `https://${PROD_REF}.supabase.co` }), [], {}), /disagree/);
    assert.throws(() => devEnvValues(dev({ BLOCKED_SUPABASE_REFS: DEV_REF }), [], {}), /BLOCKED_SUPABASE_REFS/);
    assert.throws(() => devEnvValues(null, [], {}), /\.env\.dev was not found/);
  });

  it('an empty line counts as unset', () => {
    const { values } = devEnvValues(dev({ ENFORCE_TRUSTED: '', DISCORD_BOT_TOKEN: '' }), [], {});
    assert.equal('ENFORCE_TRUSTED' in values, false);
    assert.equal('DISCORD_BOT_TOKEN' in values, false);
  });

  it('refuses when a production value is already loaded and .env.dev does not replace it', () => {
    const prod = { SUPABASE_KEY: 'prod-key', PRIVATE_KEY: '0xprod', SHARED: 'same' };
    assert.throws(
      () => devEnvValues(dev({ SUPABASE_KEY: '' }), [prod], { SUPABASE_KEY: 'prod-key', PRIVATE_KEY: '0xprod' }),
      (err) => /SUPABASE_KEY, PRIVATE_KEY/.test(err.message) && !/prod-key|0xprod/.test(err.message)
    );
    // Set in .env.dev: it will be replaced, so not a leak.
    assert.doesNotThrow(() => devEnvValues(dev({ SHARED: 'dev' }), [prod], { SHARED: 'same' }));
  });
});

describe('a real process', () => {
  let dir;
  const PROBE = String.raw`
    const envFile = require(process.argv[1]);
    try {
      const r = envFile.loadEnv();
      envFile.loadEnv();
      if (process.argv[2] === 'tamper') { process.env.SUPABASE_KEY = 'changed'; envFile.assertDevEnvIntact(); }
      console.log(JSON.stringify({ r, url: process.env.SUPABASE_URL || null, key: process.env.SUPABASE_KEY || null, token: process.env.DISCORD_BOT_TOKEN || null }));
    } catch (err) { console.log(JSON.stringify({ error: err.message })); }
  `;

  before(() => {
    // A copy of the two modules, so ROOT in lib/envFile.js is this temp folder.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flizy-envfile-'));
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(path.join(ROOT, 'lib', 'envFile.js'), path.join(dir, 'lib', 'envFile.js'));
    fs.copyFileSync(path.join(ROOT, 'lib', 'prodEnvGuard.js'), path.join(dir, 'lib', 'prodEnvGuard.js'));
    fs.copyFileSync(path.join(ROOT, 'scripts', 'devDbTarget.js'), path.join(dir, 'scripts', 'devDbTarget.js'));
    fs.writeFileSync(path.join(dir, '.env'), `SUPABASE_URL=https://${PROD_REF}.supabase.co\nSUPABASE_KEY=prod-key\nDISCORD_BOT_TOKEN=prod-token\n`);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  function run(flizyEnv, devFile, arg = '', ambient = {}) {
    if (devFile === null) fs.rmSync(path.join(dir, '.env.dev'), { force: true });
    else fs.writeFileSync(path.join(dir, '.env.dev'), devFile);
    // A clean environment: nothing from this test process leaks in. dotenv
    // resolves from the repo's node_modules, since the temp copy has none.
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(ROOT, 'node_modules'), ...ambient };
    if (flizyEnv !== undefined) env.FLIZY_ENV = flizyEnv;
    const out = spawnSync(process.execPath, ['-e', PROBE, path.join(dir, 'lib', 'envFile.js'), arg], { cwd: dir, env, encoding: 'utf8' });
    return JSON.parse(out.stdout.trim().split('\n').pop());
  }
  const DEV_FILE = `DEV_SUPABASE_REF=${DEV_REF}\nSUPABASE_URL=https://${DEV_REF}.supabase.co\nSUPABASE_DB_PASSWORD=x\nSUPABASE_KEY=dev-key\nDISCORD_BOT_TOKEN=\n`;

  it('FLIZY_ENV=dev: .env.dev only, never the production .env', () => {
    const r = run('dev', DEV_FILE);
    assert.deepEqual(r.r, { mode: 'dev', ref: DEV_REF });
    assert.equal(r.url, `https://${DEV_REF}.supabase.co`);
    assert.equal(r.key, 'dev-key');
    assert.equal(r.token, null, 'an empty token stays unset, not the production one');
  });

  it('FLIZY_ENV=dev: .env.dev beats a value already in the environment', () => {
    const r = run('dev', DEV_FILE, '', { SUPABASE_URL: `https://${PROD_REF}.supabase.co` });
    assert.equal(r.url, `https://${DEV_REF}.supabase.co`);
  });

  it('FLIZY_ENV=dev without .env.dev refuses', () => {
    assert.match(run('dev', null).error, /\.env\.dev was not found/);
  });

  it('FLIZY_ENV=dev with a production URL in .env.dev refuses', () => {
    assert.match(run('dev', DEV_FILE.replace(`SUPABASE_URL=https://${DEV_REF}`, `SUPABASE_URL=https://${PROD_REF}`)).error, /disagree/);
  });

  it('an unknown FLIZY_ENV refuses', () => {
    assert.match(run('Dev', DEV_FILE).error, /FLIZY_ENV must be unset or "dev"/);
    assert.match(run('prod', DEV_FILE).error, /FLIZY_ENV must be unset or "dev"/);
  });

  it('unset: production reads .env as before', () => {
    const r = run(undefined, DEV_FILE);
    assert.deepEqual(r.r, { mode: 'prod' });
    assert.equal(r.key, 'prod-key');
  });

  it('a dev value replaced after loading stops the bot', () => {
    assert.match(run('dev', DEV_FILE, 'tamper').error, /changed after \.env\.dev was loaded: SUPABASE_KEY/);
  });
});

describe('the Discord bot', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('loads its env only through lib/envFile, first, and checks it before connecting', () => {
    const bot = read('discord-bot.js');
    assert.doesNotMatch(bot, /require\('dotenv'\)/);
    const at = (s) => {
      const i = bot.indexOf(s);
      assert.ok(i >= 0, `missing: ${s}`);
      return i;
    };
    assert.ok(at("require('./lib/envFile')") < at("require('./lib/sentry')"));
    assert.ok(at('envFile.assertDevEnvIntact();') < at('await assertSchema();'));
    assert.match(bot, /Add it to \$\{envFileName\} \(never commit it\)/);
  });

  it('lib/sentry and lib/runtime go through it too', () => {
    for (const rel of ['lib/sentry.js', 'lib/runtime.js']) {
      const src = read(rel);
      assert.match(src, /require\('\.\/envFile'\)\.loadEnv\(\);/, rel);
      assert.doesNotMatch(src, /require\('dotenv'\)/, rel);
    }
  });

  it('the dev template names the token and the safe way to start', () => {
    const tpl = read('.env.dev.example');
    assert.match(tpl, /^DISCORD_BOT_TOKEN=$/m);
    assert.match(tpl, /FLIZY_ENV=dev node discord-bot\.js/);
    assert.doesNotMatch(tpl, /^#\s+node --env-file=\.env\.dev/m, 'not recommended: falls back to production');
  });
});

describe('the boot check names the right file', () => {
  it('.env.dev in dev, .env otherwise', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'config.js'), 'utf8');
    assert.match(src, /const file = process\.env\.FLIZY_ENV === 'dev' \? '\.env\.dev' : '\.env';/);
    assert.match(src, /console\.error\(`Fill them in \$\{file\} \(template: \$\{file\}\.example\)\.`\);/);
  });
});

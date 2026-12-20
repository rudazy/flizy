const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const K = require('../lib/keyRoles');

// Loading web/lib/claimPayout.ts under plain node, as test/claimEscrowWeb.test.js
// does: no database and no env files (an inert supabase module), and the
// extensionless relative imports Next resolves on its own.
const WEB_LIB = pathToFileURL(path.join(__dirname, '..', 'web', 'lib') + path.sep).href;
const SUPABASE_STUB =
  'data:text/javascript,' +
  encodeURIComponent('export function getSupabase(){throw new Error("no database in this test")}export function getSiteConfig(){return {}}');
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || '';
    if (parent.startsWith(WEB_LIB) && /^\.\/supabase(\.ts)?$/.test(specifier)) {
      return { url: SUPABASE_STUB, shortCircuit: true };
    }
    if (parent.startsWith(WEB_LIB) && specifier.startsWith('.') && !path.extname(specifier)) {
      const candidate = new URL(`${specifier}.ts`, parent);
      if (fs.existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

// Throwaway keys, generated for this file: never used anywhere else.
const KEYS = {
  a: `0x${'1a'.repeat(32)}`,
  b: `0x${'2b'.repeat(32)}`,
  c: `0x${'3c'.repeat(32)}`,
  d: `0x${'4d'.repeat(32)}`,
  e: `0x${'5e'.repeat(32)}`,
  f: `0x${'6f'.repeat(32)}`,
};

function distinctEnv() {
  return {
    PRIVATE_KEY: KEYS.a,
    ESCROW_PRIVATE_KEY: KEYS.b,
    CUSTODY_RELAYER_KEY: KEYS.c,
    API_RELAYER_KEY: KEYS.d,
    GAS_TOPUP_PRIVATE_KEY: KEYS.e,
    FAUCET_PRIVATE_KEY: KEYS.f,
  };
}

const derivedFrom = (ops) => ethers.keccak256(ethers.toUtf8Bytes(`flizy:escrow:v1:${ops}`));

describe('one signing key per money role', () => {
  it('passes when every role has its own key', () => {
    assert.deepEqual(K.keyCollisions(distinctEnv()), []);
    assert.doesNotThrow(() => K.assertDistinctKeys(distinctEnv()));
  });

  it('refuses every possible pair of roles sharing a key', () => {
    const roles = K.SIGNING_KEY_ROLES;
    assert.equal(roles.length, 6);
    for (let i = 0; i < roles.length; i += 1) {
      for (let j = i + 1; j < roles.length; j += 1) {
        const env = { ...distinctEnv(), [roles[j]]: distinctEnv()[roles[i]] };
        assert.deepEqual(K.keyCollisions(env), [[roles[i], roles[j]]], `${roles[i]} + ${roles[j]}`);
        assert.throws(() => K.assertDistinctKeys(env), new RegExp(`^Error: ${roles[i]} must not be the same key as ${roles[j]}\\.`));
      }
    }
  });

  it('compares keys regardless of case, 0x prefix and surrounding space', () => {
    const env = { ...distinctEnv(), CUSTODY_RELAYER_KEY: `  ${KEYS.a.slice(2).toUpperCase()} ` };
    assert.deepEqual(K.keyCollisions(env), [['PRIVATE_KEY', 'CUSTODY_RELAYER_KEY']]);
  });

  it('ignores unset, empty and placeholder values', () => {
    const env = { PRIVATE_KEY: KEYS.a, ESCROW_PRIVATE_KEY: KEYS.b, API_RELAYER_KEY: '', GAS_TOPUP_PRIVATE_KEY: 'your_gas_key_here', FAUCET_PRIVATE_KEY: 'placeholder' };
    assert.deepEqual(K.keyCollisions(env), []);
    assert.deepEqual(K.keyCollisions({}), []);
  });

  it('counts the escrow key derived from the ops key when no escrow key is set', () => {
    const env = { ...distinctEnv(), ESCROW_PRIVATE_KEY: '' };
    assert.deepEqual(K.keyCollisions(env), []);
    env.CUSTODY_RELAYER_KEY = derivedFrom(KEYS.a);
    assert.deepEqual(K.keyCollisions(env), [['CUSTODY_RELAYER_KEY', K.DERIVED_ESCROW]]);
    assert.throws(() => K.assertDistinctKeys(env), /CUSTODY_RELAYER_KEY must not be the same key as ESCROW_PRIVATE_KEY \(derived from PRIVATE_KEY\)/);
  });

  it('refuses an explicit escrow key that is the one derived from the ops key', () => {
    const env = { ...distinctEnv(), ESCROW_PRIVATE_KEY: derivedFrom(KEYS.a) };
    assert.deepEqual(K.keyCollisions(env), [['ESCROW_PRIVATE_KEY', K.DERIVED_ESCROW]]);
    assert.throws(() => K.assertDistinctKeys(env), /ESCROW_PRIVATE_KEY must be independent of PRIVATE_KEY/);
  });

  it('derives the escrow key exactly as both escrow loaders do', () => {
    assert.equal(K.derivedEscrowKey(KEYS.a), derivedFrom(KEYS.a).slice(2));
    for (const rel of ['lib/escrowWallet.js', 'web/lib/claimPayout.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert.match(src, /ethers\.keccak256\(ethers\.toUtf8Bytes\(`flizy:escrow:v1:\$\{ops\}`\)\)/, rel);
    }
  });

  it('names variables in its errors, never a key', () => {
    const env = { ...distinctEnv(), FAUCET_PRIVATE_KEY: KEYS.e };
    let message = '';
    try {
      K.assertDistinctKeys(env);
    } catch (err) {
      message = err.message;
    }
    assert.match(message, /GAS_TOPUP_PRIVATE_KEY must not be the same key as FAUCET_PRIVATE_KEY/);
    for (const key of Object.values(KEYS)) {
      assert.ok(!message.toLowerCase().includes(key.slice(2, 18).toLowerCase()), 'no key material in the message');
    }
  });
});

describe('every signing key loader applies the rule', () => {
  const saved = { ...process.env };
  const restore = () => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  };

  it('the bot escrow loader refuses an escrow key shared with another role', () => {
    const { getEscrowWallet } = require('../lib/escrowWallet');
    try {
      Object.assign(process.env, { PRIVATE_KEY: KEYS.a, ESCROW_PRIVATE_KEY: KEYS.c, CUSTODY_RELAYER_KEY: KEYS.c });
      assert.throws(() => getEscrowWallet(), /ESCROW_PRIVATE_KEY must not be the same key as CUSTODY_RELAYER_KEY/);
      process.env.ESCROW_PRIVATE_KEY = derivedFrom(KEYS.a);
      process.env.CUSTODY_RELAYER_KEY = KEYS.d;
      assert.throws(() => getEscrowWallet(), /ESCROW_PRIVATE_KEY must be independent of PRIVATE_KEY/);
    } finally {
      restore();
    }
  });

  it('the custody relayer refuses a key shared with any other role', () => {
    const { relayerWallet } = require('../lib/custody/redeem');
    try {
      for (const k of K.SIGNING_KEY_ROLES) delete process.env[k];
      process.env.PRIVATE_KEY = KEYS.a;
      process.env.ESCROW_PRIVATE_KEY = KEYS.b;
      assert.throws(() => relayerWallet(null, KEYS.a), /PRIVATE_KEY must not be the same key as CUSTODY_RELAYER_KEY/);
      assert.throws(() => relayerWallet(null, KEYS.b), /ESCROW_PRIVATE_KEY must not be the same key as CUSTODY_RELAYER_KEY/);
      process.env.API_RELAYER_KEY = KEYS.d;
      assert.throws(() => relayerWallet(null, KEYS.d), /CUSTODY_RELAYER_KEY must not be the same key as API_RELAYER_KEY/);
      assert.equal(relayerWallet(null, KEYS.c).address, new ethers.Wallet(KEYS.c).address);
    } finally {
      restore();
    }
  });

  it('the API relayer also refuses a collision between two other roles', () => {
    const { apiRelayerWallet } = require('../lib/api/allowanceSend');
    const env = { ...distinctEnv(), FAUCET_PRIVATE_KEY: KEYS.e };
    assert.throws(() => apiRelayerWallet(null, env), /GAS_TOPUP_PRIVATE_KEY must not be the same key as FAUCET_PRIVATE_KEY/);
    assert.ok(apiRelayerWallet(null, distinctEnv()));
  });

  it('the gas top-up refuses a key shared with escrow, on both sides', async () => {
    const env = { ...distinctEnv(), GAS_TOPUP_PRIVATE_KEY: KEYS.b };
    const bot = require('../lib/gasTopup');
    assert.throws(() => bot.topupConfig(env), /ESCROW_PRIVATE_KEY must not be the same key as GAS_TOPUP_PRIVATE_KEY/);
    const site = await import('../web/lib/gasTopup.ts');
    assert.throws(() => site.topupConfig(env), /ESCROW_PRIVATE_KEY must not be the same key as GAS_TOPUP_PRIVATE_KEY/);
    assert.ok(bot.topupConfig(distinctEnv()).address);
  });

  it('the site escrow loader refuses a shared or derived-equal escrow key', async () => {
    const web = await import('../web/lib/claimPayout.ts');
    const chain = { id: 'giwa_sepolia', chainId: 91342 };
    try {
      Object.assign(process.env, { PRIVATE_KEY: KEYS.a, ESCROW_PRIVATE_KEY: KEYS.a });
      assert.throws(() => web.getEscrowWallet(chain), /PRIVATE_KEY must not be the same key as ESCROW_PRIVATE_KEY/);
      process.env.ESCROW_PRIVATE_KEY = derivedFrom(KEYS.a);
      assert.throws(() => web.getEscrowWallet(chain), /ESCROW_PRIVATE_KEY must be independent of PRIVATE_KEY/);
    } finally {
      restore();
    }
  });

  it('every loader that reads a role key calls the rule, and the bots check at boot', () => {
    const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    const loaders = [
      ['lib/escrowWallet.js', /function getEscrowWallet\(provider\) \{\n  assertDistinctKeys\(\);/],
      ['lib/custody/redeem.js', /assertDistinctKeys\(\{ \.\.\.process\.env, CUSTODY_RELAYER_KEY: raw \}\);\n  return new ethers\.Wallet\(raw, provider\);/],
      ['lib/api/allowanceSend.js', /assertDistinctKeys\(env\);\n  return new ethers\.Wallet\(raw, provider\);/],
      ['lib/gasTopup.js', /assertDistinctKeys\(env\);/],
      ['web/lib/gasTopup.ts', /assertDistinctKeys\(env\);/],
      ['lib/gatorExecute.js', /assertDistinctKeys\(\);\n  return new ethers\.Wallet\(key, provider\);/],
      ['web/lib/gatorExecute.ts', /assertDistinctKeys\(\);\n  return new ethers\.Wallet\(key, provider\);/],
      ['web/lib/claimPayout.ts', /\): ethers\.Wallet \{\n  assertDistinctKeys\(\);\n  const explicit = process\.env\.ESCROW_PRIVATE_KEY/],
      ['web/lib/faucet.ts', /assertDistinctKeys\(\);\n  return key;/],
    ];
    for (const [rel, pattern] of loaders) assert.match(read(rel).replace(/\r\n/g, '\n'), pattern, rel);
    const runtime = read('lib/runtime.js');
    const check = runtime.indexOf("require('./keyRoles').assertDistinctKeys();");
    assert.ok(check > 0 && check < runtime.indexOf('const opsWallet = new ethers.Wallet('), 'runtime refuses before the ops wallet exists');
    // Every file that reads one of the role keys from the environment is covered above.
    const covered = new Set([...loaders.map(([rel]) => rel), 'lib/runtime.js', 'lib/keyRoles.js', 'web/lib/keyRoles.ts']);
    const scan = (dir) =>
      fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'generated' ? [] : scan(rel);
        return /\.(js|ts)$/.test(e.name) ? [rel] : [];
      });
    const readers = [...scan('lib'), ...scan('web/lib')].filter((rel) =>
      /(process\.env|env)\.(PRIVATE_KEY|ESCROW_PRIVATE_KEY|CUSTODY_RELAYER_KEY|API_RELAYER_KEY|GAS_TOPUP_PRIVATE_KEY|FAUCET_PRIVATE_KEY)\b/.test(read(rel))
    );
    for (const rel of readers) assert.ok(covered.has(rel), `${rel} reads a role key but is not covered by the rule`);
  });
});

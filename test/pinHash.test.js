/**
 * Versioned PIN and password hashes (web/lib/cryptoPin.ts), the PIN pepper
 * (web/lib/pinPepper.ts) and the compare-and-set upgrade from v1 to v2
 * (web/lib/hashUpgrade.ts), through the real gates: checkPin and
 * requirePassword.
 */

const { describe, it, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeSupabase } = require('./helpers/fakeSupabase');

const PIN = '482915';
const PASSWORD = 'Secret1!';
const ACCOUNT = 'acc-hash';
const PEPPER_A = 'pepper-a-for-tests-only-0123456789abcdef';
const PEPPER_B = 'pepper-b-for-tests-only-0123456789abcdef';

/** A v1 hash exactly as the site wrote them before F2: "<salt>:<hash>", scrypt N 2^14. */
function v1Hash(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

let C;
let pinGate;
let passwordGate;
let upgrade;
let pepper;
const savedEnv = { NODE_ENV: process.env.NODE_ENV, PIN_PEPPER: process.env.PIN_PEPPER };

before(async () => {
  C = await import('../web/lib/cryptoPin.ts');
  pinGate = await import('../web/lib/pinGate.ts');
  passwordGate = await import('../web/lib/passwordGate.ts');
  upgrade = await import('../web/lib/hashUpgrade.ts');
  pepper = await import('../web/lib/pinPepper.ts');
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** The client with every accounts update answering with an error. */
function updatesFail(client) {
  return {
    ...client,
    from(table) {
      const q = client.from(table);
      if (table === 'accounts') {
        q.update = () => ({
          eq() {
            return this;
          },
          then(resolve) {
            resolve({ error: { message: 'write refused' } });
          },
        });
      }
      return q;
    },
    rpc: client.rpc ? client.rpc.bind(client) : undefined,
  };
}

describe('hash formats', () => {
  it('new hashes are v2 with the agreed costs', async () => {
    assert.match(await C.hashPin(PIN), /^v2\$pin\$14\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.match(await C.hashPassword(PASSWORD), /^v2\$pw\$15\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  });

  it('v1 hashes still verify, and are marked for upgrade', async () => {
    const pinV1 = v1Hash(PIN);
    const pwV1 = v1Hash(PASSWORD);
    assert.equal(await C.verifyPin(PIN, pinV1), true);
    assert.equal(await C.verifyPin('000000', pinV1), false);
    assert.equal(await C.verifyPassword(PASSWORD, pwV1), true);
    assert.equal(await C.verifyPassword('Secret2!', pwV1), false);
    assert.equal(C.pinNeedsRehash(pinV1), true);
    assert.equal(C.passwordNeedsRehash(pwV1), true);
    assert.equal(C.pinNeedsRehash(await C.hashPin(PIN)), false);
    assert.equal(C.passwordNeedsRehash(await C.hashPassword(PASSWORD)), false);
  });

  it('a v2 PIN made with one pepper fails with another', async () => {
    const stored = await C.hashPin(PIN, { PIN_PEPPER: PEPPER_A });
    assert.equal(await C.verifyPin(PIN, stored, { PIN_PEPPER: PEPPER_A }), true);
    assert.equal(await C.verifyPin(PIN, stored, { PIN_PEPPER: PEPPER_B }), false);
  });

  it('a PIN hash is never accepted as a password, nor the other way round', async () => {
    assert.equal(await C.verifyPassword(PIN, await C.hashPin(PIN)), false);
    assert.equal(await C.verifyPin(PASSWORD, await C.hashPassword(PASSWORD)), false);
  });

  it('refuses malformed and out-of-range stored hashes without throwing', async () => {
    const good = await C.hashPassword(PASSWORD);
    const [, , , salt, hash] = good.split('$');
    for (const bad of [`v2$pw$13$${salt}$${hash}`, `v2$pw$18$${salt}$${hash}`, `v2$pw$15$${salt}`, `v2$xx$15$${salt}$${hash}`, `v2$pw$15$zz$${hash}`, 'ab:zz', '', null]) {
      assert.equal(await C.verifyPassword(PASSWORD, bad), false, String(bad));
    }
  });
});

describe('PIN pepper', () => {
  it('outside production an unset pepper falls back to the test-only value', () => {
    assert.equal(pepper.pinPepper({}), pepper.TEST_PIN_PEPPER);
    assert.equal(pepper.pinPepper({ NODE_ENV: 'development' }), pepper.TEST_PIN_PEPPER);
  });

  it('in production a missing, short or reused pepper is refused, naming variables only', () => {
    assert.throws(() => pepper.pinPepper({ NODE_ENV: 'production' }), /PIN_PEPPER is not set/);
    assert.throws(() => pepper.pinPepper({ NODE_ENV: 'production', PIN_PEPPER: 'short' }), /shorter than 32 characters/);
    for (const other of ['WALLET_DERIVATION_SECRET', 'OAUTH_STATE_SECRET', 'MERCHANT_REFERRAL_HMAC_KEY']) {
      assert.throws(() => pepper.pinPepper({ NODE_ENV: 'production', PIN_PEPPER: PEPPER_A, [other]: PEPPER_A }), new RegExp(`same value as ${other}`));
    }
    const key = `0x${'ab'.repeat(32)}`;
    assert.throws(() => pepper.pinPepper({ NODE_ENV: 'production', PIN_PEPPER: key.slice(2), PRIVATE_KEY: key }), /same value as PRIVATE_KEY/);
    let message = '';
    try {
      pepper.pinPepper({ NODE_ENV: 'production', PIN_PEPPER: PEPPER_A, OAUTH_STATE_SECRET: PEPPER_A });
    } catch (err) {
      message = err.message;
    }
    assert.ok(!message.includes(PEPPER_A));
    assert.equal(pepper.pinPepper({ NODE_ENV: 'production', PIN_PEPPER: PEPPER_A }), PEPPER_A);
  });

  it('a set but unusable pepper is refused outside production too', () => {
    assert.throws(() => pepper.pinPepper({ PIN_PEPPER: 'short' }), /shorter than 32/);
  });

  it('checkPin refuses in production without a pepper, before any counter moves', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: v1Hash(PIN) }], login_attempts: [] });
    process.env.NODE_ENV = 'production';
    delete process.env.PIN_PEPPER;
    await assert.rejects(pinGate.checkPin(fake.client, ACCOUNT, PIN), /PIN_PEPPER is not set/);
    assert.equal(fake.db.tables.login_attempts.length, 0);
    assert.match(fake.db.tables.accounts[0].unlock_pin_hash, /^[0-9a-f]+:[0-9a-f]+$/, 'not rewritten');
  });
});

describe('upgrade on a successful check', () => {
  it('a correct v1 PIN passes checkPin and is rewritten as v2', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: v1Hash(PIN) }], login_attempts: [] });
    assert.deepEqual(await pinGate.checkPin(fake.client, ACCOUNT, PIN), { ok: true });
    const stored = fake.db.tables.accounts[0].unlock_pin_hash;
    assert.match(stored, /^v2\$pin\$14\$/);
    assert.equal(await C.verifyPin(PIN, stored), true);
    // And the next check works on the upgraded hash.
    assert.deepEqual(await pinGate.checkPin(fake.client, ACCOUNT, PIN), { ok: true });
  });

  it('a wrong PIN is not rewritten and still counts toward the lockout', async () => {
    const v1 = v1Hash(PIN);
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: v1 }], login_attempts: [] });
    const out = await pinGate.checkPin(fake.client, ACCOUNT, '000000');
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'wrong');
    assert.equal(fake.db.tables.accounts[0].unlock_pin_hash, v1);
    assert.ok(fake.db.tables.login_attempts.length > 0, 'a failure was recorded');
  });

  it('a correct v1 password passes requirePassword and is rewritten as v2', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, password_hash: v1Hash(PASSWORD) }], login_attempts: [] });
    assert.deepEqual(await passwordGate.requirePassword(fake.client, ACCOUNT, PASSWORD, 'test'), { ok: true });
    assert.match(fake.db.tables.accounts[0].password_hash, /^v2\$pw\$15\$/);
  });

  it('a failed rehash never fails the PIN check or the password check', async () => {
    const pinFake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: v1Hash(PIN) }], login_attempts: [] });
    assert.deepEqual(await pinGate.checkPin(updatesFail(pinFake.client), ACCOUNT, PIN), { ok: true });
    const pwFake = createFakeSupabase({ accounts: [{ id: ACCOUNT, password_hash: v1Hash(PASSWORD) }], login_attempts: [] });
    assert.deepEqual(await passwordGate.requirePassword(updatesFail(pwFake.client), ACCOUNT, PASSWORD, 'test'), { ok: true });
  });

  it('compare-and-set: a hash changed in the meantime is not overwritten', async () => {
    const original = v1Hash(PIN);
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: 'changed-elsewhere' }] });
    const wrote = await upgrade.upgradeStoredHash(fake.client, ACCOUNT, 'unlock_pin_hash', original, () => C.hashPin(PIN));
    assert.equal(wrote, true, 'the write itself succeeded');
    assert.equal(fake.db.tables.accounts[0].unlock_pin_hash, 'changed-elsewhere');
  });

  it('a hash that cannot be made is skipped, not thrown', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: ACCOUNT, unlock_pin_hash: 'x' }] });
    const wrote = await upgrade.upgradeStoredHash(fake.client, ACCOUNT, 'unlock_pin_hash', 'x', async () => {
      throw new Error('no pepper');
    });
    assert.equal(wrote, false);
    assert.equal(fake.db.tables.accounts[0].unlock_pin_hash, 'x');
  });
});

describe('wiring', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

  it('login compares against a v2 dummy for unknown emails, and upgrades a correct v1 password', () => {
    const src = read('web/app/api/auth/login/route.ts');
    assert.match(src, /let dummyHash: Promise<string> \| null = null;/);
    assert.match(src, /dummyHash = hashPassword\('flizy-login-timing-dummy'\);/);
    assert.match(src, /const stored = data\?\.password_hash \|\| \(await dummyPasswordHash\(\)\);\n\s+const matches = await verifyPassword\(password, stored\);/);
    const fail = src.indexOf("return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });");
    const up = src.indexOf("await upgradeStoredHash(supabase, data.id, 'password_hash', stored, () => hashPassword(password));");
    assert.ok(fail > 0 && up > fail);
  });

  /**
   * A call that is not awaited returns a Promise, which is always truthy:
   * `if (!verifyPassword(...))` would then let every password through. Each
   * call must be awaited, returned from an arrow (the upgrade callback), or
   * the login's memoised dummy.
   */
  function unawaitedCalls(src) {
    const bad = [];
    for (const m of src.matchAll(/\b(verifyPin|verifyPassword|hashPin|hashPassword)\(/g)) {
      const lead = src.slice(Math.max(0, m.index - 16), m.index);
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index);
      if (/^\s*import\b/.test(line) || /\bfunction\s+$/.test(lead)) continue;
      if (/await\s+\(?$/.test(lead) || /=>\s*$/.test(lead) || /dummyHash = $/.test(lead)) continue;
      bad.push(src.slice(Math.max(0, m.index - 20), m.index + m[0].length).trim());
    }
    return bad;
  }

  it('every site call to the hash functions awaits them', () => {
    for (const rel of ['web/lib/pinGate.ts', 'web/lib/passwordGate.ts', 'web/app/api/auth/login/route.ts', 'web/app/api/auth/signup/route.ts', 'web/app/api/account/password/route.ts', 'web/app/api/pin/route.ts']) {
      assert.deepEqual(unawaitedCalls(read(rel)), [], rel);
    }
  });

  it('the await check itself catches a missing await', () => {
    assert.deepEqual(unawaitedCalls('if (!verifyPassword(password, stored)) {'), ['if (!verifyPassword(']);
    assert.deepEqual(unawaitedCalls('const ok = await verifyPin(pin, s);'), []);
  });

  it('the bots refuse to start in production without a usable pepper', () => {
    const src = read('lib/runtime.js');
    assert.match(src, /assertSecuritySwitchesOn\(\{ warn: console\.error \}\);\n\s+assertPinPepper\(\);/);
  });
});

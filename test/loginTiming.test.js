/**
 * A failed login costs the same whatever is behind the email.
 *
 * v1 password hashes are scrypt N 2^14; v2 are N 2^15, twice the work, and
 * an unknown email is checked against a v2 dummy. Before this, a wrong
 * password on an account still holding a v1 hash came back in about half the
 * time, which told a stranger that the email had an account.
 *
 * What is pinned: verifyPassword spends exactly 2^15 of scrypt work for every
 * stored format (v1, v2, unreadable, empty, a PIN hash), right or wrong; the
 * answer itself is unchanged; the login builds its dummy once, retries a
 * failed build, and answers an unknown email and a wrong password with the
 * same status and body.
 *
 * Work is counted by wrapping crypto.scrypt, so the test cannot pass or fail
 * on how busy the machine is.
 *
 * Run: node --test test/loginTiming.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PASSWORD = 'Secret1!';
const FULL = 2 ** 15;

/** A v1 hash exactly as the site wrote them before F2: "<salt>:<hash>", scrypt N 2^14. */
function v1Hash(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

let C;
const realScrypt = crypto.scrypt;
let spent = 0;

before(async () => {
  C = await import('../web/lib/cryptoPin.ts');
  // cryptoPin.ts reads crypto.scrypt at call time, so this sees every pass.
  crypto.scrypt = function counted(secret, salt, keylen, opts, cb) {
    spent += opts && opts.N ? opts.N : 0;
    return realScrypt.call(this, secret, salt, keylen, opts, cb);
  };
});

after(() => {
  crypto.scrypt = realScrypt;
});

async function work(fn) {
  spent = 0;
  const result = await fn();
  return { result, spent };
}

describe('every password check costs a v2 check', () => {
  it('a wrong password on a v1 hash, a v2 hash, and the unknown-email dummy cost the same', async () => {
    const v1 = v1Hash(PASSWORD);
    const v2 = await C.hashPassword(PASSWORD);
    const dummy = await C.hashPassword('flizy-login-timing-dummy');
    const cases = {
      'v1, wrong password': await work(() => C.verifyPassword('wrong', v1)),
      'v2, wrong password': await work(() => C.verifyPassword('wrong', v2)),
      'unknown email (v2 dummy)': await work(() => C.verifyPassword('wrong', dummy)),
    };
    for (const [label, { result, spent: n }] of Object.entries(cases)) {
      assert.equal(result, false, label);
      assert.equal(n, FULL, `${label}: ${n} of scrypt work`);
    }
  });

  it('a right password costs the same too, and still verifies in both formats', async () => {
    const v1 = await work(() => C.verifyPassword(PASSWORD, v1Hash(PASSWORD)));
    assert.equal(v1.result, true);
    // v1Hash itself runs scryptSync, which the wrapper does not count.
    assert.equal(v1.spent, FULL);
    const stored = await C.hashPassword(PASSWORD);
    const v2 = await work(() => C.verifyPassword(PASSWORD, stored));
    assert.equal(v2.result, true);
    assert.equal(v2.spent, FULL);
  });

  it('a hash that cannot be read pays the whole cost and is refused', async () => {
    const pinHash = await C.hashPin('482915', { PIN_PEPPER: 'pepper-a-for-tests-only-0123456789abcdef' });
    for (const bad of ['', null, 'ab:zz', 'v2$pw$13$00$00', 'v2$xx$15$00$00', pinHash]) {
      const { result, spent: n } = await work(() => C.verifyPassword(PASSWORD, bad));
      assert.equal(result, false, String(bad).slice(0, 20));
      assert.equal(n, FULL, `${String(bad).slice(0, 20)}: ${n}`);
    }
  });

  it('PIN checks are unchanged: v1 and v2 PINs already cost the same', async () => {
    const env = { PIN_PEPPER: 'pepper-a-for-tests-only-0123456789abcdef' };
    const v2 = await C.hashPin('482915', env);
    const { result, spent: n } = await work(() => C.verifyPin('000000', v2, env));
    assert.equal(result, false);
    assert.equal(n, 2 ** 14);
  });
});

describe('the login route', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web/app/api/auth/login/route.ts'), 'utf8').replace(/\r\n/g, '\n');

  it('builds the dummy once, lazily, and does not keep a failed build', () => {
    assert.match(src, /let dummyHash: Promise<string> \| null = null;/);
    assert.match(src, /if \(!dummyHash\) \{\n\s+dummyHash = hashPassword\('flizy-login-timing-dummy'\);/);
    assert.match(src, /dummyHash\.catch\(\(\) => \{\n\s+dummyHash = null;\n\s+\}\);/);
    assert.equal(src.split("hashPassword('flizy-login-timing-dummy')").length - 1, 1, 'one place builds it');
  });

  it('answers an unknown email and a wrong password the same way', () => {
    assert.match(src, /const stored = data\?\.password_hash \|\| \(await dummyPasswordHash\(\)\);\n\s+const matches = await verifyPassword\(password, stored\);\n\s+if \(!data\?\.password_hash \|\| !matches\) \{/);
    assert.equal(src.split("{ error: 'Invalid credentials' }, { status: 401 }").length - 1, 1, 'one 401 for both');
  });
});

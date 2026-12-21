/**
 * The bot (lib/cryptoPin.js, lib/pinPepper.js) and the site
 * (web/lib/cryptoPin.ts, web/lib/pinPepper.ts) read the same hash formats and
 * the same pepper rule, because the site cannot import the root lib/ on
 * Vercel. Fixed vectors below were computed once with plain node:crypto (fixed
 * salt 000102...0f, fixed test pepper), independent of either copy; both must
 * accept them. Test values only.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const botPin = require('../lib/cryptoPin');
const botPepper = require('../lib/pinPepper');
const { pepperReport } = require('../scripts/check-security-settings');

const PEPPER = 'vector-pepper-for-drift-tests-only-0123456789';
const ENV = { PIN_PEPPER: PEPPER };
const PIN = '482915';
const PASSWORD = 'Secret1!';
const V1_PIN = '000102030405060708090a0b0c0d0e0f:95e059bb354440ada65ef642d81696ff7b2413f54175bbd6e65d3125f1b02c3a';
const V2_PIN = 'v2$pin$14$000102030405060708090a0b0c0d0e0f$e720df168bf36548059dfb8d9910fe109aa5a605d4cb89642837a117ddf3d14e';
const V2_PW = 'v2$pw$15$000102030405060708090a0b0c0d0e0f$b4b90978caf0c8be4bb1b8f12d5bb0cfe77bec2ae03e17cc8d775cd132309b64';

let site;
let sitePepper;
before(async () => {
  site = await import('../web/lib/cryptoPin.ts');
  sitePepper = await import('../web/lib/pinPepper.ts');
});

describe('PIN and password hashes: fixed vectors on both sides', () => {
  it('both accept the v1 PIN vector and reject a wrong PIN', async () => {
    assert.equal(await botPin.verifyPin(PIN, V1_PIN, ENV), true);
    assert.equal(await site.verifyPin(PIN, V1_PIN, ENV), true);
    assert.equal(await botPin.verifyPin('482916', V1_PIN, ENV), false);
    assert.equal(await site.verifyPin('482916', V1_PIN, ENV), false);
  });

  it('both accept the v2 PIN vector with its pepper, and reject it with another', async () => {
    assert.equal(await botPin.verifyPin(PIN, V2_PIN, ENV), true);
    assert.equal(await site.verifyPin(PIN, V2_PIN, ENV), true);
    const other = { PIN_PEPPER: 'a-different-pepper-for-drift-tests-0123456789' };
    assert.equal(await botPin.verifyPin(PIN, V2_PIN, other), false);
    assert.equal(await site.verifyPin(PIN, V2_PIN, other), false);
  });

  it('the site accepts the v2 password vector; the bot reads no passwords', async () => {
    assert.equal(await site.verifyPassword(PASSWORD, V2_PW), true);
    assert.equal(await site.verifyPassword('Secret2!', V2_PW), false);
    assert.equal(await botPin.verifyPin(PASSWORD, V2_PW, ENV), false, 'a pw hash is not a PIN hash');
  });

  it('a PIN the site hashes now verifies on the bot', async () => {
    const stored = await site.hashPin(PIN, ENV);
    assert.equal(await botPin.verifyPin(PIN, stored, ENV), true);
  });
});

describe('PIN pepper rule: bot and site agree', () => {
  const key = `0x${'cd'.repeat(32)}`;
  const cases = [
    {},
    { PIN_PEPPER: 'short' },
    { PIN_PEPPER: PEPPER },
    { PIN_PEPPER: PEPPER, WALLET_DERIVATION_SECRET: PEPPER },
    { PIN_PEPPER: PEPPER, OAUTH_STATE_SECRET: PEPPER, MERCHANT_REFERRAL_HMAC_KEY: PEPPER },
    { PIN_PEPPER: key.slice(2), ESCROW_PRIVATE_KEY: key },
    { PIN_PEPPER: `  ${PEPPER}  ` },
  ];

  it('same constants and the same problems for every case', () => {
    assert.equal(sitePepper.PIN_PEPPER_MIN_LENGTH, botPepper.PIN_PEPPER_MIN_LENGTH);
    assert.equal(sitePepper.TEST_PIN_PEPPER, botPepper.TEST_PIN_PEPPER);
    assert.deepEqual([...sitePepper.MUST_DIFFER_FROM], [...botPepper.MUST_DIFFER_FROM]);
    for (const env of cases) {
      assert.deepEqual(sitePepper.pinPepperProblems(env), botPepper.pinPepperProblems(env), JSON.stringify(Object.keys(env)));
      for (const nodeEnv of ['production', 'development']) {
        const e = { ...env, NODE_ENV: nodeEnv };
        const run = (fn) => {
          try {
            return fn(e);
          } catch (err) {
            return `throws: ${err.message}`;
          }
        };
        assert.equal(run(sitePepper.pinPepper), run(botPepper.pinPepper));
      }
    }
  });
});

describe('scripts/check-security-settings.js: PIN_PEPPER', () => {
  it('reports set, long enough and distinct, names only', () => {
    assert.deepEqual(pepperReport({ PIN_PEPPER: PEPPER }), { lines: ['PIN_PEPPER: set, long enough, distinct'], ok: true });
    const bad = pepperReport({ PIN_PEPPER: PEPPER, WALLET_DERIVATION_SECRET: PEPPER });
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.lines, ['FAIL: PIN_PEPPER must not be the same value as WALLET_DERIVATION_SECRET']);
    assert.ok(!bad.lines.join('\n').includes(PEPPER), 'never the value');
    assert.deepEqual(pepperReport({}), { lines: ['FAIL: PIN_PEPPER is not set'], ok: false });
  });
});

/**
 * lib/keyRoles.js (bots) and web/lib/keyRoles.ts (site) are one rule in two
 * files, because the site cannot import the root lib/ on Vercel. Same roles,
 * same collisions, same messages, for every case below.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { ethers } = require('ethers');

const bot = require('../lib/keyRoles');

let site;
before(async () => {
  site = await import('../web/lib/keyRoles.ts');
});

const k = (byte) => `0x${byte.repeat(32)}`;
const derived = (ops) => ethers.keccak256(ethers.toUtf8Bytes(`flizy:escrow:v1:${ops}`));

function cases() {
  const base = {
    PRIVATE_KEY: k('11'),
    ESCROW_PRIVATE_KEY: k('22'),
    CUSTODY_RELAYER_KEY: k('33'),
    API_RELAYER_KEY: k('44'),
    GAS_TOPUP_PRIVATE_KEY: k('55'),
    FAUCET_PRIVATE_KEY: k('66'),
  };
  const out = [{}, base, { PRIVATE_KEY: k('11') }, { ...base, ESCROW_PRIVATE_KEY: 'your_escrow_key' }];
  const roles = Object.keys(base);
  for (const a of roles) {
    for (const b of roles) if (a !== b) out.push({ ...base, [b]: base[a] });
  }
  out.push({ ...base, ESCROW_PRIVATE_KEY: derived(k('11')) });
  out.push({ ...base, ESCROW_PRIVATE_KEY: '', API_RELAYER_KEY: derived(k('11')) });
  out.push({ ...base, CUSTODY_RELAYER_KEY: base.PRIVATE_KEY.slice(2).toUpperCase(), FAUCET_PRIVATE_KEY: base.PRIVATE_KEY });
  return out;
}

function thrown(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err.message;
  }
}

describe('key roles: bot and site agree', () => {
  it('list the same roles in the same order, and name the derived escrow the same', () => {
    assert.deepEqual([...site.SIGNING_KEY_ROLES], [...bot.SIGNING_KEY_ROLES]);
    assert.equal(site.DERIVED_ESCROW, bot.DERIVED_ESCROW);
  });

  it('find the same collisions and throw the same messages', () => {
    const all = cases();
    assert.ok(all.length > 30);
    for (const env of all) {
      assert.deepEqual(site.keyCollisions(env), bot.keyCollisions(env), JSON.stringify(Object.keys(env)));
      assert.equal(thrown(() => site.assertDistinctKeys(env)), thrown(() => bot.assertDistinctKeys(env)));
    }
  });

  it('normalize and derive identically', () => {
    for (const raw of [k('ab'), k('ab').slice(2), ` ${k('AB')} `, 'nope', '', undefined, null]) {
      assert.equal(site.normalizeKey(raw), bot.normalizeKey(raw));
    }
    for (const ops of [k('11'), '', 'not a key']) {
      assert.equal(site.derivedEscrowKey(ops), bot.derivedEscrowKey(ops));
    }
  });
});

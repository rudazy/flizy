/**
 * lib/walletKey.js (bots) and web/lib/walletKey.ts (site) are one rule in two
 * files, because the site cannot import the root lib/ on Vercel. Both must give
 * the key the generated columns hold: lower() of the stored value.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const bot = require('../lib/walletKey');

let site;
before(async () => {
  site = await import('../web/lib/walletKey.ts');
});

describe('walletKey: bot and site agree', () => {
  it('give the same key for every input', () => {
    const inputs = [
      '0x52908400098527886E0F7030069857D2E4169EE7',
      '0x52908400098527886e0f7030069857d2e4169ee7',
      '  0xABCDEFabcdef0123456789ABCDEFabcdef012345 ',
      '',
      undefined,
      null,
      12345,
      'not-an-address',
    ];
    for (const value of inputs) {
      assert.equal(site.walletKey(value), bot.walletKey(value), String(value));
    }
  });

  it('match what lower() stores for a checksummed address', () => {
    const stored = '0x52908400098527886E0F7030069857D2E4169EE7';
    assert.equal(bot.walletKey(stored), stored.toLowerCase());
  });
});

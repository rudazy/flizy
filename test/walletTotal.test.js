/**
 * The Wallet page's big number is the total value of the wallet in ETH.
 *
 * What is pinned: ETH plus every held token at its GIWA pool price (FLZ by
 * name, other listed tokens by address, any letter case); a token with no
 * price, a zero or unreadable balance, or a bad price adds nothing; no ETH
 * figure means no total; the page shows the total under "Total value", falls
 * back to the ETH balance under "Available" when prices cannot be read, still
 * hides it behind the eye, and leaves every token row as it was.
 *
 * Run: node --test test/walletTotal.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');
const close = (a, b) => Math.abs(a - b) < 1e-12;

const DCAT = '0x58fB4D3DA82F5d610ad36E6e39e674C17B32Ffd1';
const TUSD = '0x4F28C18600c312Bfa8e8281D882e0EC306F82446';
const FLZ_ADDR = '0x308be8f71DA695f18E70D2243a446e1fD1566BA6';

let W;
before(async () => {
  W = await import('../web/lib/walletTotal.ts');
});

describe('the price table', () => {
  it('keys listed tokens by lowercase address and FLZ by name, and drops bad prices', () => {
    const table = W.priceTable([
      { symbol: 'FLZ', priceEth: '0.0129' },
      { symbol: 'DCAT', address: DCAT, priceEth: '0.002' },
      { symbol: 'TUSD', address: TUSD, priceEth: '0.0003' },
      { symbol: 'IZY', address: '0x8CA7A8F78abC8dA471df82BE4F374e1661e34473', priceEth: null },
      { symbol: 'MAKI', address: '0xd08d83cdf19Db8CCd53Ed462034c8631De5F693d', priceEth: '-1' },
    ]);
    assert.deepEqual([...table.entries()], [
      ['FLZ', 0.0129],
      [DCAT.toLowerCase(), 0.002],
      [TUSD.toLowerCase(), 0.0003],
    ]);
  });
});

describe('the total', () => {
  const prices = new Map([
    ['FLZ', 0.01],
    [DCAT.toLowerCase(), 0.002],
    [TUSD.toLowerCase(), 0.0004],
  ]);

  it('is the ETH plus every priced token at its price', () => {
    const total = W.walletTotalEth(
      0.5,
      [
        { symbol: 'FLZ', address: FLZ_ADDR, verified: true, balance: '100' },
        { symbol: 'DCAT', address: DCAT.toUpperCase().replace('0X', '0x'), verified: false, balance: '50' },
        { symbol: 'TUSD', address: TUSD, verified: true, balance: '25' },
      ],
      prices
    );
    // 0.5 + 100 x 0.01 + 50 x 0.002 + 25 x 0.0004
    assert.ok(close(total, 0.5 + 1 + 0.1 + 0.01), String(total));
  });

  it('leaves out a token with no price, and a zero or unreadable balance', () => {
    const total = W.walletTotalEth(
      1,
      [
        { symbol: 'XYZ', address: '0x' + '9'.repeat(40), balance: '1000' },
        { symbol: 'DCAT', address: DCAT, balance: '0' },
        { symbol: 'DCAT', address: DCAT, balance: 'not a number' },
        { symbol: 'NONE', address: null, balance: '5' },
      ],
      prices
    );
    assert.equal(total, 1);
  });

  it('is only ETH when nothing else is held, and nothing when the ETH is not known', () => {
    assert.equal(W.walletTotalEth(0.25, [], prices), 0.25);
    assert.equal(W.walletTotalEth(0, [], prices), 0);
    assert.equal(W.walletTotalEth(null, [{ symbol: 'FLZ', address: null, verified: true, balance: '1' }], prices), null);
    assert.equal(W.walletTotalEth(Number.NaN, [], prices), null);
  });

  it('an unverified token called FLZ is not priced as FLZ', () => {
    const fake = { symbol: 'FLZ', address: '0x' + '7'.repeat(40), verified: false, balance: '1000' };
    assert.equal(W.priceOf(fake, prices), undefined);
    assert.equal(W.walletTotalEth(0, [fake], prices), 0);
  });
});

describe('the Wallet page', () => {
  const page = read('web/components/WalletBalances.tsx');

  it('shows the total under "Total value", and the ETH balance under "Available" when prices cannot be read', () => {
    assert.match(page, /\{pricesFailed \? t\('balances\.available'\) : t\('balances\.totalValue'\)\}/);
    assert.match(page, /\) : totalEth != null \? \(\n\s+formatAmount\(totalEth\)\n\s+\) : pricesFailed && native \? \(\n\s+formatAmount\(native\.balance\)/);
    assert.match(page, /const totalEth = prices \? walletTotalEth\(ethHeld, tokens, prices\) : null;/);
    const words = read('web/lib/i18n/wallet.ts');
    assert.match(words, /'balances\.totalValue': 'Total value',/);
    assert.match(words, /'balances\.totalValue': 'Nilai total',/);
  });

  it('still hides the big number behind the eye', () => {
    assert.match(page, /\{hidden \? \(\n\s+HIDDEN\n\s+\) : totalEth != null \?/);
  });

  it('leaves every token row and the Savings button as they were', () => {
    assert.match(page, /const value = isFlz && market && balance != null \? balance \* market\.priceEth : null;/);
    assert.match(page, /available=\{reserveReady && native\?\.balance != null && native\.balance !== '' \? String\(native\.balance\) : null\}/);
  });
});

/**
 * The wallet never waits forever on its balances.
 *
 * Covers: GET /api/holdings reads ETH, tokens and NFTs under one shared time
 * budget (token batches no longer wait up to 8 seconds each, one after
 * another), and reports what it could not read instead of hanging; the NFT
 * reads run beside the token reads; the dashboard records a failed or
 * unanswered holdings read; and the wallet then says so with a retry, in
 * English and Indonesian, instead of "Loading balances..." with no end.
 *
 * Run: node --test test/holdingsBudget.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('GET /api/holdings answers within one budget', () => {
  const src = read('web/app/api/holdings/route.ts');

  it('bounds the ETH read and every token batch by the time left in one budget', () => {
    assert.match(src, /const CHAIN_READ_BUDGET_MS = 8000;/);
    assert.match(src, /const readUntil = Date\.now\(\) \+ CHAIN_READ_BUDGET_MS;/);
    assert.match(src, /await withDeadline\(provider\.getBalance\(wallet\), CHAIN_READ_BUDGET_MS\)/);
    assert.match(src, /const ms = Math\.min\(TOKEN_READ_MS, timeLeft\(\)\);/);
    assert.match(src, /if \(ms <= 0\) return unread\(t\);/, 'past the budget a token is reported unread, not read');
  });

  it('reads NFTs beside the tokens, and reports them unknown when out of time', () => {
    assert.match(src, /const nftRead = withDeadline\(loadNftHoldings\(provider, wallet\), CHAIN_READ_BUDGET_MS\)\.catch/);
    assert.match(src, /nfts = await nftRead;/);
    assert.doesNotMatch(src, /await loadNftHoldings\(/, 'no NFT read waiting behind the tokens');
    assert.match(src, /error: 'Could not read NFT'/);
  });
});

describe('the wallet says when balances could not load', () => {
  let T;
  before(async () => {
    T = await import('../web/lib/i18n/wallet.ts');
  });

  it('the dashboard records a failed or unanswered holdings read', () => {
    const src = read('web/components/DashboardProvider.tsx');
    assert.match(src, /fetch\('\/api\/holdings'\)\.catch\(\(\) => null\)/);
    assert.match(src, /if \(ho\) setHoldings\(ho\);\n\s*setHoldingsFailed\(!ho\);/, 'the last balances stay; the failure is recorded');
  });

  it('shows the failure and a retry instead of loading with no end', () => {
    const src = read('web/components/WalletBalances.tsx');
    assert.match(src, /holdingsFailed && !refreshing \? \(/);
    assert.match(src, /onClick=\{\(\) => void refreshAll\(\)\}/);
    assert.match(src, /\{t\('common\.tryAgain'\)\}/);
  });

  it('in English and Indonesian', () => {
    assert.equal(T.walletEn['balances.loadFailed'], 'Balances could not be loaded.');
    assert.ok(T.walletId['balances.loadFailed'] && T.walletId['balances.loadFailed'] !== T.walletEn['balances.loadFailed']);
  });
});

/**
 * The on-ramp services, before any database or provider is involved.
 *
 * What is pinned: the lifecycle the app checks is exactly the one the database
 * enforces, and an authorised card payment never becomes spendable directly;
 * the Flizy fee is 0 with nothing configured, rounds half up, prefers the
 * provider's own tier and refuses an ambiguous configuration; eligibility
 * fails closed (Nigeria goes to its own route, only GIWA delivery, the
 * provider's verification route only, every limit counted); a quote is
 * refused when stale or malformed and priced with every line; an order copies
 * its quote exactly and delivers only to the account's own wallet; none of
 * these services talks to a database or the network.
 *
 * Run: node --test test/onrampServices.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let M, F, E, Q, O, C;
before(async () => {
  M = await import('../web/lib/onramp/model.ts');
  F = await import('../web/lib/onramp/fees.ts');
  E = await import('../web/lib/onramp/eligibility.ts');
  Q = await import('../web/lib/onramp/quote.ts');
  O = await import('../web/lib/onramp/order.ts');
  C = await import('../web/lib/onramp/config.ts');
});

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const WALLET = '0x' + 'ab'.repeat(20);
const NOW = new Date('2027-01-05T12:00:00Z');
const inMinutes = (m) => new Date(NOW.getTime() + m * 60_000);

describe('the lifecycle', () => {
  it('is exactly the one the database enforces', () => {
    const sql = read('supabase/migrations/20261230120000_fiat_onramp_foundation.sql');
    const fromSql = [];
    for (const m of sql.matchAll(/when '([a-z_]+)' then to_state in \(([^)]+)\)/g)) {
      for (const to of m[2].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1))) fromSql.push(`${m[1]}->${to}`);
    }
    const fromApp = M.allMoves().map(([a, b]) => `${a}->${b}`);
    assert.deepEqual(fromApp.sort(), fromSql.sort());
    assert.ok(fromApp.length > 30);
  });

  it('never makes an authorised payment spendable directly, and final states stay final', () => {
    assert.equal(M.canMove('payment_authorised', 'available'), false);
    assert.equal(M.canMove('payment_authorised', 'delivered_reconciled'), false);
    assert.equal(M.canMove('settlement_pending', 'delivered_reconciled'), true);
    assert.equal(M.canMove('delivered_reconciled', 'available'), true);
    for (const state of M.FINAL_STATES) {
      for (const to of M.ORDER_STATES) assert.equal(M.canMove(state, to), false, `${state} -> ${to}`);
    }
  });

  it('delivers on GIWA only, and keeps Nigeria off this route', () => {
    assert.deepEqual([...M.DELIVERY_NETWORKS], ['giwa', 'giwa_sepolia']);
    assert.equal(M.isDeliveryNetwork('base'), false);
    assert.equal(M.EXCLUDED_COUNTRIES.NG, 'served_by_other_route');
  });
});

describe('the Flizy fee', () => {
  const tier = (over) => ({ provider: null, fiatCurrency: 'USD', minMinor: 0n, maxMinor: null, bps: 0, fixedMinor: 0n, enabled: true, ...over });

  it('is 0 with nothing configured, and with the 0 defaults', () => {
    assert.equal(F.flizyFeeMinor(5000n, 'USD', 'transak', []), 0n);
    assert.equal(F.flizyFeeMinor(5000n, 'USD', 'transak', [tier({})]), 0n);
  });

  it('ignores disabled tiers and other currencies', () => {
    assert.equal(F.flizyFeeMinor(5000n, 'USD', 'transak', [tier({ bps: 700, enabled: false })]), 0n);
    assert.equal(F.flizyFeeMinor(5000n, 'USD', 'transak', [tier({ bps: 700, fiatCurrency: 'EUR' })]), 0n);
  });

  it('rounds half up, adds the fixed part, and covers its range inclusively', () => {
    // 7% of 25.01 USD is 175.07 cents, so 175.
    assert.equal(F.flizyFeeMinor(2501n, 'USD', 'transak', [tier({ bps: 700 })]), 175n);
    // 6% of 25.25 is 151.5, so 152.
    assert.equal(F.flizyFeeMinor(2525n, 'USD', 'transak', [tier({ bps: 600 })]), 152n);
    assert.equal(F.flizyFeeMinor(1000n, 'USD', 'transak', [tier({ bps: 100, fixedMinor: 25n })]), 35n);
    const ranged = [tier({ minMinor: 1000n, maxMinor: 2500n, bps: 800 }), tier({ minMinor: 2501n, maxMinor: 5000n, bps: 700 })];
    assert.equal(F.flizyFeeMinor(2500n, 'USD', 'transak', ranged), 200n);
    assert.equal(F.flizyFeeMinor(2501n, 'USD', 'transak', ranged), 175n);
    assert.equal(F.flizyFeeMinor(999n, 'USD', 'transak', ranged), 0n);
  });

  it("prefers the provider's own tier, and refuses two that match equally", () => {
    const tiers = [tier({ bps: 800 }), tier({ provider: 'transak', bps: 500 })];
    assert.equal(F.flizyFeeMinor(10000n, 'USD', 'transak', tiers), 500n);
    assert.equal(F.flizyFeeMinor(10000n, 'USD', 'moonpay', tiers), 800n);
    assert.throws(() => F.flizyFeeMinor(10000n, 'USD', 'transak', [tier({ bps: 1 }), tier({ bps: 2 })]), F.FeeConfigError);
    assert.throws(() => F.flizyFeeMinor(0n, 'USD', 'transak', []), F.FeeConfigError);
  });

  it('reads a database row with every default at 0', () => {
    const t = F.feeTierFromRow({ provider: null, fiat_currency: 'USD', min_minor: '0', max_minor: null, flizy_fee_bps: 0, flizy_fee_fixed_minor: '0', enabled: false });
    assert.deepEqual(t, { provider: null, fiatCurrency: 'USD', minMinor: 0n, maxMinor: null, bps: 0, fixedMinor: 0n, enabled: false });
  });
});

describe('eligibility', () => {
  const on = () => C.onrampConfig({ FIAT_ONRAMP_MODULE: 'on' });
  const method = (over = {}) => ({
    provider: 'transak', method: 'card_visa', country: 'GB', fiatCurrency: 'GBP', asset: 'ETH', network: 'giwa',
    verification: 'provider_kyc', enabled: true, ...over,
  });
  const base = (over = {}) => ({
    config: on(), provider: 'transak', accountId: ACCOUNT, walletAddress: WALLET, country: 'GB', fiatCurrency: 'GBP',
    fiatAmountMinor: 5000n, paymentMethod: 'card_visa', asset: 'ETH', network: 'giwa', methods: [method()], limits: [],
    spentLast24hMinor: 0n, spentLast30dMinor: 0n, ...over,
  });

  it('allows an offered route, on the provider verification route it states', () => {
    assert.deepEqual(E.checkEligibility(base()), { eligible: true, verification: 'provider_kyc', reasons: [] });
    const simple = E.checkEligibility(base({ methods: [method({ verification: 'provider_simplified' })] }));
    assert.equal(simple.verification, 'provider_simplified');
  });

  it('says no with the module off, and to Nigeria on this route', () => {
    assert.deepEqual(E.checkEligibility(base({ config: C.onrampConfig({}) })).reasons, ['module_off']);
    const ng = E.checkEligibility(base({ country: 'NG', fiatCurrency: 'NGN', methods: [method({ country: 'NG', fiatCurrency: 'NGN' })] }));
    assert.deepEqual(ng, { eligible: false, verification: null, reasons: ['served_by_other_route'] });
  });

  it('says no to any delivery but GIWA, an unoffered route, an unknown verification and no wallet', () => {
    assert.deepEqual(E.checkEligibility(base({ network: 'base', methods: [method({ network: 'base' })] })).reasons, ['network_not_delivered']);
    assert.deepEqual(E.checkEligibility(base({ methods: [] })).reasons, ['not_offered']);
    assert.deepEqual(E.checkEligibility(base({ methods: [method({ enabled: false })] })).reasons, ['not_offered']);
    assert.deepEqual(E.checkEligibility(base({ methods: [method({ verification: 'unknown' })] })).reasons, ['verification_unknown']);
    assert.ok(E.checkEligibility(base({ walletAddress: null })).reasons.includes('no_wallet'));
  });

  it('counts every limit: per order, rolling 24 hours and 30 days, country and account', () => {
    const lim = (over) => ({ scope: 'country', country: 'GB', accountId: null, period: 'per_order', fiatCurrency: 'GBP', maxMinor: 10000n, enabled: true, ...over });
    assert.equal(E.checkEligibility(base({ limits: [lim({})] })).eligible, true);
    assert.deepEqual(E.checkEligibility(base({ fiatAmountMinor: 10001n, limits: [lim({})] })).reasons, ['over_per_order_limit']);
    assert.deepEqual(
      E.checkEligibility(base({ spentLast24hMinor: 6000n, limits: [lim({ period: 'rolling_24h' })] })).reasons,
      ['over_rolling_24h_limit']
    );
    assert.deepEqual(
      E.checkEligibility(base({ spentLast30dMinor: 95001n, limits: [lim({ period: 'rolling_30d', maxMinor: 100000n })] })).reasons,
      ['over_rolling_30d_limit']
    );
    const mine = lim({ scope: 'account', country: null, accountId: ACCOUNT, maxMinor: 1000n });
    assert.deepEqual(E.checkEligibility(base({ limits: [mine] })).reasons, ['over_per_order_limit']);
    // Someone else's limit and a disabled limit do not apply.
    assert.equal(E.checkEligibility(base({ limits: [lim({ scope: 'account', country: null, accountId: 'other', maxMinor: 1n }), lim({ maxMinor: 1n, enabled: false })] })).eligible, true);
  });

  it('never treats a small amount as a reason to skip verification', () => {
    const tiny = E.checkEligibility(base({ fiatAmountMinor: 100n }));
    assert.equal(tiny.verification, 'provider_kyc');
  });
});

describe('quotes', () => {
  const quote = (over = {}) => ({
    provider: 'transak', providerQuoteId: 'q-1', paymentMethod: 'card_visa', country: 'GB', fiatCurrency: 'GBP',
    fiatAmountMinor: 5000n, asset: 'ETH', network: 'giwa', cryptoAmountBase: 12345678901234567n, cryptoDecimals: 18,
    providerFeeMinor: 199n, providerSpreadMinor: 50n, networkFeeMinor: 10n, taxMinor: 0n, expiresAt: inMinutes(5), ...over,
  });

  it('prices a good quote: the Flizy fee is 0, and the total is what the provider charges', () => {
    const row = Q.quoteRow(ACCOUNT, quote(), [], NOW);
    assert.equal(row.flizy_fee_minor, '0');
    assert.equal(row.total_minor, '5000');
    assert.equal(row.crypto_amount_base, '12345678901234567');
    assert.equal(row.provider_fee_minor, '199');
    assert.equal(row.expires_at, inMinutes(5).toISOString());
  });

  it('adds an enabled Flizy fee on top, as its own line', () => {
    const tiers = [{ provider: null, fiatCurrency: 'GBP', minMinor: 0n, maxMinor: null, bps: 100, fixedMinor: 0n, enabled: true }];
    const row = Q.quoteRow(ACCOUNT, quote(), tiers, NOW);
    assert.equal(row.flizy_fee_minor, '50');
    assert.equal(row.total_minor, '5050');
  });

  it('refuses a stale, malformed or empty quote', () => {
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ expiresAt: inMinutes(-1) }), [], NOW), Q.QuoteError);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ expiresAt: new Date(NOW.getTime() + 10_000) }), [], NOW), /expired/);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ network: 'base' }), [], NOW), /network/);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ cryptoAmountBase: 0n }), [], NOW), /nothing/);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ providerFeeMinor: -1n }), [], NOW), /negative/);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ providerFeeMinor: 5000n }), [], NOW), /whole amount/);
    assert.throws(() => Q.quoteRow(ACCOUNT, quote({ cryptoDecimals: 40 }), [], NOW), /decimals/);
    assert.throws(() => Q.quoteRow('', quote(), [], NOW), /account/);
  });
});

describe('orders', () => {
  const stored = (over = {}) => ({ ...Q.quoteRow(ACCOUNT, {
    provider: 'transak', providerQuoteId: 'q-1', paymentMethod: 'card_visa', country: 'GB', fiatCurrency: 'GBP',
    fiatAmountMinor: 5000n, asset: 'ETH', network: 'giwa', cryptoAmountBase: 10n ** 16n, cryptoDecimals: 18,
    providerFeeMinor: 199n, providerSpreadMinor: 50n, networkFeeMinor: 10n, taxMinor: 0n, expiresAt: inMinutes(5),
  }, [], NOW), id: 'quote-1', ...over });

  it('copies the quote exactly and delivers to the account wallet', () => {
    const q = stored();
    const row = O.orderRow({ accountId: ACCOUNT, walletAddress: WALLET, quote: q, idempotencyKey: 'order-key-0001', now: NOW });
    assert.equal(row.state, 'created');
    assert.equal(row.destination_address, WALLET);
    assert.equal(row.quote_id, 'quote-1');
    for (const k of ['fiat_amount_minor', 'crypto_amount_base', 'provider_fee_minor', 'provider_spread_minor', 'flizy_fee_minor', 'network_fee_minor', 'tax_minor', 'total_minor', 'network', 'asset']) {
      assert.equal(row[k], q[k], k);
    }
  });

  it("refuses another account's quote, no wallet, a bad key and an expired quote", () => {
    assert.throws(() => O.orderRow({ accountId: 'someone-else', walletAddress: WALLET, quote: stored(), idempotencyKey: 'order-key-0001', now: NOW }), /another account/);
    assert.throws(() => O.orderRow({ accountId: ACCOUNT, walletAddress: null, quote: stored(), idempotencyKey: 'order-key-0001', now: NOW }), /wallet/);
    assert.throws(() => O.orderRow({ accountId: ACCOUNT, walletAddress: WALLET, quote: stored(), idempotencyKey: 'short', now: NOW }), /idempotency/);
    assert.throws(() => O.orderRow({ accountId: ACCOUNT, walletAddress: WALLET, quote: stored(), idempotencyKey: 'bad key with spaces', now: NOW }), /idempotency/);
    assert.throws(
      () => O.orderRow({ accountId: ACCOUNT, walletAddress: WALLET, quote: stored(), idempotencyKey: 'order-key-0001', now: inMinutes(10) }),
      /expired/
    );
  });
});

describe('the services touch nothing outside themselves', () => {
  it('no network call, no screen, no imported client; only store.ts reads or writes the database', () => {
    const dir = path.join(ROOT, 'web/lib/onramp');
    for (const f of fs.readdirSync(dir)) {
      const src = read(`web/lib/onramp/${f}`);
      assert.doesNotMatch(src, /getSupabase|from '[^']*supabase[^']*'|\bfetch\(|XMLHttpRequest|from 'next\//, f);
      assert.doesNotMatch(src, /^['"]use client['"]/m, f);
      if (f !== 'store.ts') assert.doesNotMatch(src, /\.from\('|\.rpc\(/, `${f} goes through store.ts`);
    }
  });
});

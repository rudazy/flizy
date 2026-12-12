/**
 * Merchant Mode slice 8: pricing and sponsored gas
 * (web/lib/merchantPricing.ts, lib/gasTopup.js and web/lib/gasTopup.ts with a
 * merchant, the checkout pay paths, migration 20261212130000_merchant_pricing.sql).
 *
 * Pinned: a request's fee is 0 with fees off, 0 in the pilot, 0 while it fits
 * this month's free volume, and otherwise the merchant fee, whole; the free
 * volume used is not cancelled allowance requests made this calendar month;
 * the settings are checked; merchant gas comes from its own budget, never
 * counts against the general caps nor they against it, logs a 'capped' row
 * when it stops, and is off with its caps unset; only fee-free merchant
 * payments ask for it, on the site and in chat.
 *
 * Run: node --test test/merchantPricing.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

const GT = require('../lib/gasTopup');
let P;
let WG;
before(async () => {
  P = await import('../web/lib/merchantPricing.ts');
  WG = await import('../web/lib/gasTopup.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const ME = 'acc-shop';
const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const FEES = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: '0x' + '42'.repeat(20), FEE_MERCHANT_BPS: '50' };
let n = 0;

function db({ pilot = null, txs = [] } = {}) {
  return createFakeSupabase({
    accounts: [{ id: ME, merchant_pilot_until: pilot }],
    api_transactions: txs.map((t) => {
      n += 1;
      return { id: `req-${n}`, platform_id: 'plat-1', source: 'merchant', asset: 'TUSD', state: 'accepted', merchant_fee_bps: 0, merchant_fee_reason: 'allowance', created_at: '2026-12-05T10:00:00.000Z', amount: '1000000', ...t };
    }),
  }).client;
}
const usd = (d) => BigInt(Math.round(d * 1e6));

describe('a new request\'s fee', () => {
  it('is none with fees off, whatever else', async () => {
    assert.deepEqual(await P.merchantFeeFor(db(), ME, 'plat-1', usd(10), NOW, {}), { bps: 0, reason: 'fees_off' });
  });

  it('is none during the pilot, and the fee once it ends', async () => {
    assert.deepEqual(await P.merchantFeeFor(db({ pilot: '2027-01-01T00:00:00.000Z' }), ME, 'plat-1', usd(10), NOW, FEES), { bps: 0, reason: 'pilot' });
    assert.deepEqual(await P.merchantFeeFor(db({ pilot: '2026-12-01T00:00:00.000Z' }), ME, 'plat-1', usd(10), NOW, FEES), { bps: 50, reason: 'fee' });
  });

  it('is none while the request fits this month\'s free volume, and the fee on all of one that does not', async () => {
    const env = { ...FEES, MERCHANT_FREE_MONTHLY_USD: '100' };
    const used = db({ txs: [{ amount: String(usd(60)) }, { amount: String(usd(30)) }] });
    assert.deepEqual(await P.merchantFeeFor(used, ME, 'plat-1', usd(10), NOW, env), { bps: 0, reason: 'allowance' }, '90 + 10 fits 100');
    assert.deepEqual(await P.merchantFeeFor(used, ME, 'plat-1', usd(11), NOW, env), { bps: 50, reason: 'fee' }, '90 + 11 does not');
  });

  it('counts only not cancelled allowance requests in tUSD made this calendar month', async () => {
    const used = db({
      txs: [
        { amount: String(usd(40)) },
        { amount: String(usd(500)), state: 'cancelled' },
        { amount: String(usd(500)), merchant_fee_bps: 50, merchant_fee_reason: 'fee' },
        { amount: String(usd(500)), merchant_fee_reason: 'pilot' },
        { amount: String(usd(500)), merchant_fee_reason: 'fees_off' },
        { amount: String(usd(500)), created_at: '2026-11-30T23:59:59.000Z' },
        { amount: String(usd(500)), platform_id: 'plat-other' },
      ],
    });
    assert.equal(await P.freeUsedThisMonth(used, 'plat-1', NOW), usd(40));
    assert.equal(await P.freeUsedThisMonth(used, null, NOW), 0n);
    assert.equal(P.monthStart(NOW), '2026-12-01T00:00:00.000Z');
  });

  it('uses MERCHANT_FEE_BPS when set, and refuses a malformed setting', async () => {
    assert.deepEqual(await P.merchantFeeFor(db(), ME, 'plat-1', usd(10), NOW, { ...FEES, MERCHANT_FEE_BPS: '25' }), { bps: 25, reason: 'fee' });
    assert.throws(() => P.merchantPricing({ ...FEES, MERCHANT_FEE_BPS: '2000' }), /0 to 1000/);
    assert.throws(() => P.merchantPricing({ ...FEES, MERCHANT_FREE_MONTHLY_USD: 'lots' }), /dollar amount/);
    assert.equal(P.merchantPricing({}).freeMonthlyUnits, 0n, 'no free volume by default');
  });

  it('tells the hub where the business stands', async () => {
    const s = await P.pricingStatus(db({ txs: [{ amount: String(usd(12.5)) }] }), ME, 'plat-1', NOW, { ...FEES, MERCHANT_FREE_MONTHLY_USD: '100' });
    assert.deepEqual(s, { feesOn: true, feeBps: 50, pilotUntil: null, allowance: { used: '12.5', total: '100' }, referred: { joined: 0, qualified: 0 } });
    assert.equal((await P.pricingStatus(db(), ME, 'plat-1', NOW, FEES)).allowance, null);
  });

  it('is what a new request fixes on itself', () => {
    const src = read('web/lib/merchantRequests.ts');
    assert.match(src, /const fee = await merchantFeeFor\(db, accountId, platform\.id, req\.amountUnits, now\);/);
    assert.match(src, /merchant_fee_bps: fee\.bps,\s*merchant_fee_reason: fee\.reason,/);
  });
});

describe('sponsored gas for a merchant\'s customers', () => {
  const ON = { GAS_TOPUP_ENABLED: 'true', GAS_TOPUP_PRIVATE_KEY: '0x' + '22'.repeat(32), PRIVATE_KEY: '0x' + '33'.repeat(32), FEE_ETH_USD_RATE: '3000' };
  const day = new Date().toISOString();
  const rows = () => [
    { id: 'g1', wallet: '0x' + '11'.repeat(20), usd_micro: '400000', status: 'sent', created_at: day },
    { id: 'm1', wallet: '0x' + '11'.repeat(20), usd_micro: '300000', status: 'sent', created_at: day, purpose: 'merchant', merchant_account_id: ME },
    { id: 'm2', wallet: '0x' + '12'.repeat(20), usd_micro: '200000', status: 'sent', created_at: day, purpose: 'merchant', merchant_account_id: 'acc-other' },
    { id: 'c1', wallet: '0x' + '12'.repeat(20), usd_micro: '900000', status: 'capped', created_at: day, purpose: 'merchant', merchant_account_id: ME },
  ];

  for (const [name, mod] of [['bot', () => GT], ['site', () => WG]]) {
    it(`keeps the two budgets apart (${name})`, async () => {
      const m = mod();
      const fake = createFakeSupabase({ gas_topups: rows() }).client;
      assert.equal(await m.toppedUpTotalToday(fake), 400000n, 'general: merchant rows left out');
      assert.equal(await m.toppedUpToday(fake, '0x' + '11'.repeat(20)), 400000n);
      assert.equal(await m.merchantToppedUpToday(fake, null), 500000n, 'merchant: every business, capped rows left out');
      assert.equal(await m.merchantToppedUpToday(fake, ME), 300000n);
    });

    it(`sponsors only within the merchant caps, and only with both set (${name})`, async () => {
      const m = mod();
      const fake = createFakeSupabase({ gas_topups: rows() }).client;
      const shortfall = 100_000_000_000n; // 0.0000001 ETH: a fraction of a cent at $3,000
      const merchant = { accountId: ME };
      assert.equal(await m.topupWouldCover({ supabase: fake, wallet: '0x' + '13'.repeat(20), shortfallWei: shortfall, env: { ...ON, MERCHANT_GAS_DAILY_CAP_USD: '5', MERCHANT_GAS_PER_MERCHANT_DAILY_USD: '1' }, merchant }), true);
      assert.equal(await m.topupWouldCover({ supabase: fake, wallet: '0x' + '13'.repeat(20), shortfallWei: shortfall, env: { ...ON, MERCHANT_GAS_DAILY_CAP_USD: '5', MERCHANT_GAS_PER_MERCHANT_DAILY_USD: '0.3' }, merchant }), false, 'this business is at its cap');
      assert.equal(await m.topupWouldCover({ supabase: fake, wallet: '0x' + '13'.repeat(20), shortfallWei: shortfall, env: { ...ON, MERCHANT_GAS_DAILY_CAP_USD: '0.5', MERCHANT_GAS_PER_MERCHANT_DAILY_USD: '1' }, merchant }), false, 'every business is at the cap');
      // Caps unset: an ordinary top-up, on the general budget.
      assert.equal(await m.topupWouldCover({ supabase: fake, wallet: '0x' + '13'.repeat(20), shortfallWei: shortfall, env: ON, merchant }), true);
      const cfg = m.topupConfig(ON);
      assert.equal(cfg.merchantDailyCap, 0n);
      assert.equal(cfg.merchantPerDailyCap, 0n);
    });
  }

  it('logs a capped row and pays nothing when a merchant cap stops it', async () => {
    const { db: store, client: fake } = createFakeSupabase({ gas_topups: rows() });
    const sent = [];
    const r = await GT.topUpGasDeposit({
      supabase: fake,
      provider: { getFeeData: async () => ({ maxFeePerGas: 1n }), getBalance: async () => 10n ** 18n, broadcastTransaction: async () => sent.push(1) },
      entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
      wallet: '0x' + '13'.repeat(20),
      accountId: 'acc-tolu',
      shortfallWei: 100_000_000_000n,
      env: { ...ON, MERCHANT_GAS_DAILY_CAP_USD: '5', MERCHANT_GAS_PER_MERCHANT_DAILY_USD: '0.3' },
      merchant: { accountId: ME },
      log: { warn() {}, info() {} },
    });
    assert.deepEqual(r, { ok: false, reason: 'merchant daily cap reached' });
    assert.equal(sent.length, 0);
    const logged = store.tables.gas_topups.filter((r) => r.status === 'capped' && r.account_id === 'acc-tolu');
    assert.equal(logged.length, 1, 'one capped row kept for review');
    assert.equal(logged[0].purpose, 'merchant');
    assert.equal(logged[0].merchant_account_id, ME);
    assert.equal(logged[0].reason, 'merchant daily cap reached');
  });

  it('is asked for only by fee-free merchant payments, on the site and in chat', () => {
    const site = read('web/app/api/checkout/[id]/pay/route.ts');
    assert.match(site, /const gasSponsor = fresh\.fixedFeeBps === 0 \? \{ accountId: fresh\.platformAccountId \} : null;/);
    assert.match(site, /gatorGasReserveWei\(provider, walletAddr, gasSponsor\)/);
    assert.match(site, /data: approveData, gasSponsor \}\)/);
    assert.match(site, /data: payData,\s*gasSponsor,/);
    const chat = read('lib/api/checkoutPay.js');
    assert.match(chat, /const gasSponsor = view\.fixedFeeBps === 0 \? \{ accountId: view\.platformAccountId \} : null;/);
    assert.match(chat, /data: approveData, gasSponsor \}\)/);
    assert.match(chat, /data: payData,\s*gasSponsor,/);
    assert.match(read('lib/gatorExecute.js'), /shortfallWei: shortfall,\s*merchant: gasSponsor,/);
    assert.match(read('web/lib/gatorExecute.ts'), /shortfallWei: shortfall,\s*merchant: args\.gasSponsor \?\? null,/);
  });
});

describe('the migration', () => {
  it('adds the pilot, the merchant budget columns and the capped status, under a new rule name', () => {
    const sql = read('supabase/migrations/20261212130000_merchant_pricing.sql');
    assert.match(sql, /alter table public\.accounts add column if not exists merchant_pilot_until timestamptz;/);
    assert.match(sql, /add column if not exists merchant_fee_reason text;/);
    assert.match(sql, /merchant_fee_reason in \('fees_off', 'pilot', 'allowance', 'fee'\)/);
    assert.match(sql, /add column if not exists purpose text not null default 'general';/);
    assert.match(sql, /check \(status in \('pending', 'sent', 'failed', 'capped'\)\)/);
    assert.match(sql, /add constraint gas_topups_status_check_v2/);
    assert.match(sql, /check \(\(purpose = 'merchant'\) = \(merchant_account_id is not null\)\)/);
  });

  it('keeps a merchant top-up tied to its business: deleting the account is refused, never nulled into the check', () => {
    const sql = read('supabase/migrations/20261212140000_merchant_topup_fk_restrict.sql');
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    assert.match(sql, /foreign key \(merchant_account_id\) references public\.accounts \(id\) on delete restrict;/);
    assert.match(sql, /c\.confdeltype <> 'r'/, 'drops the old key by its column, whatever its name');
    assert.match(sql, /raise exception 'gas_topups_merchant_account_fkey_v2 is missing or not on delete restrict'/);
  });
});

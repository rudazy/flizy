/**
 * Merchant Mode slice 10: pilot figures on the traction dashboard
 * (web/lib/merchantPilot.ts, web/lib/merchantPilotData.ts,
 * web/components/MerchantPilotPanel.tsx, migration
 * 20261212160000_merchant_chain.sql, and the chain written on merchant rows).
 *
 * Pinned: every figure is split testnet and mainnet by the chain on the row;
 * a row with no chain is counted on neither side and reported; paid rate,
 * payers, repeat payers, payment-to-verified, week activity, referrals,
 * sponsored gas and false paid are computed as their definitions say; the
 * team's businesses are left out without team; new requests and gas top-ups
 * carry their chain.
 *
 * Run: node --test test/merchantPilot.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');
const GT = require('../lib/gasTopup');

let M;
before(async () => {
  M = await import('../web/lib/merchantPilot.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const TEST = 91342;
const MAIN = 1;
const NOW = Date.parse('2026-12-31T00:00:00.000Z');
const day = (d, h = 0) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + d * 86_400_000 + h * 3_600_000).toISOString();

let n = 0;
function req(over = {}) {
  n += 1;
  return { id: `r${n}`, merchant: 'shop', chainId: TEST, state: 'confirmed', amount: '1000000', createdAt: day(0), settledAt: day(0, 1), ...over };
}
const rc = (r, payer, over = {}) => ({ transactionId: r.id, payer, units: r.amount, txHash: `0x${r.id}`, ...over });

function input(over = {}) {
  return { now: NOW, requests: [], receipts: [], starts: [], gas: [], referrals: [], excluded: [], ...over };
}

describe('the figures', () => {
  it('split by the chain on each row, never mixed', () => {
    const t = req();
    const m = req({ chainId: MAIN });
    const r = M.computePilot(input({ requests: [t, m, req({ chainId: TEST, state: 'accepted' })], receipts: [rc(t, '0xa'), rc(m, '0xb')] }), { exclude: false });
    assert.deepEqual([r.testnet.requests, r.testnet.paid, r.testnet.paidRate], [2, 1, 50]);
    assert.deepEqual([r.mainnet.requests, r.mainnet.paid, r.mainnet.paidRate], [1, 1, 100]);
    assert.equal(M.networkOf(91342), 'testnet');
    assert.equal(M.networkOf(12345), 'mainnet');
    assert.equal(M.networkOf(null), null);
  });

  it('a row with no chain is counted on neither side, and reported', () => {
    const r = M.computePilot(input({ requests: [req({ chainId: null })], gas: [{ merchant: 'shop', chainId: null, status: 'sent', usdMicro: '5' }] }), { exclude: false });
    assert.deepEqual([r.testnet.requests, r.mainnet.requests, r.unclassified], [0, 0, 2]);
  });

  it('merchants, distinct payers per merchant, and repeat payers', () => {
    const a1 = req();
    const a2 = req();
    const a3 = req();
    const b1 = req({ merchant: 'other' });
    const r = M.computePilot(
      input({ requests: [a1, a2, a3, b1], receipts: [rc(a1, '0xa'), rc(a2, '0xA'), rc(a3, '0xb'), rc(b1, '0xa')] }),
      { exclude: false }
    ).testnet;
    assert.equal(r.merchants, 2);
    assert.equal(r.payersMedian, 1.5, 'shop has 2 payers, other has 1');
    assert.equal(r.repeatPayers, 1, '0xa paid shop twice (case does not matter); paying another shop is not a repeat');
  });

  it('payment to verified: from the Flizy wallet payment starting to settled, the median; outside wallets left out', () => {
    const a = req({ settledAt: day(0, 0.01) }); // 36 s after its start
    const b = req({ settledAt: day(0, 0.02) }); // 72 s
    const c = req(); // outside wallet: no start on Flizy
    const r = M.computePilot(
      input({ requests: [a, b, c], receipts: [rc(a, '0xa'), rc(b, '0xb'), rc(c, '0xc')], starts: [{ txHash: '0xunrelated', at: day(-1) }, { txHash: `0x${b.id}`, at: day(0) }, { txHash: `0x${a.id}`, at: day(0) }] }),
      { exclude: false }
    ).testnet;
    assert.deepEqual([r.confirmMedianSec, r.confirmSample], [54, 2]);
  });

  it('false paid: marked paid with recorded payments short of the amount', () => {
    const ok = req();
    const short = req();
    const none = req();
    const r = M.computePilot(input({ requests: [ok, short, none], receipts: [rc(ok, '0xa'), rc(short, '0xb', { units: '999999' })] }), { exclude: false }).testnet;
    assert.equal(r.falsePaid, 2);
  });

  it('active in week 1, 2 and 4, of the businesses whose week has ended', () => {
    const r = M.computePilot(
      input({
        now: Date.parse(day(15)),
        requests: [
          req({ merchant: 's1', createdAt: day(0) }),
          req({ merchant: 's1', createdAt: day(8) }),
          req({ merchant: 's2', createdAt: day(1) }),
          req({ merchant: 's3', createdAt: day(10) }),
        ],
      }),
      { exclude: false }
    ).testnet;
    assert.deepEqual(r.activeWeek, { 1: { active: 2, of: 2 }, 2: { active: 1, of: 2 }, 4: { active: 0, of: 0 } });
  });

  it('referrals and sponsored gas by network; capped top-ups counted, never spent', () => {
    const r = M.computePilot(
      input({
        referrals: [{ merchant: 'shop', chainId: TEST }, { merchant: 'x', chainId: MAIN }],
        gas: [
          { merchant: 'shop', chainId: TEST, status: 'sent', usdMicro: '120000' },
          { merchant: 'shop', chainId: TEST, status: 'capped', usdMicro: '900000' },
          { merchant: 'shop', chainId: TEST, status: 'failed', usdMicro: '50000' },
          { merchant: 'shop', chainId: MAIN, status: 'sent', usdMicro: '7' },
        ],
      }),
      { exclude: false }
    );
    assert.deepEqual([r.testnet.referrals, r.testnet.gasUsdMicro, r.testnet.gasCapped], [1, '120000', 1]);
    assert.deepEqual([r.mainnet.referrals, r.mainnet.gasUsdMicro], [1, '7']);
  });

  it('without team leaves out the team businesses', () => {
    const team = req({ merchant: 'team' });
    const data = input({ requests: [req(), team], referrals: [{ merchant: 'team', chainId: TEST }], gas: [{ merchant: 'team', chainId: TEST, status: 'sent', usdMicro: '9' }], excluded: ['team'] });
    const without = M.computePilot(data, { exclude: true }).testnet;
    const everyone = M.computePilot(data, { exclude: false }).testnet;
    assert.deepEqual([without.requests, without.referrals, without.gasUsdMicro], [1, 0, '0']);
    assert.deepEqual([everyone.requests, everyone.referrals, everyone.gasUsdMicro], [2, 1, '9']);
  });
});

describe('the chain on each row', () => {
  it('a new request carries the chain it is paid on', () => {
    assert.match(read('web/lib/merchantRequests.ts'), /chain_id: getWebChain\(\)\.chainId,/);
  });

  it('a gas top-up row carries its chain, capped ones too', async () => {
    const fake = createFakeSupabase({ gas_topups: [{ id: 'm', wallet: '0x' + '11'.repeat(20), usd_micro: '300000', status: 'sent', created_at: new Date().toISOString(), purpose: 'merchant', merchant_account_id: 'shop' }] });
    await GT.topUpGasDeposit({
      supabase: fake.client,
      provider: { getFeeData: async () => ({ maxFeePerGas: 1n }), getBalance: async () => 10n ** 18n },
      entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
      wallet: '0x' + '13'.repeat(20),
      accountId: 'acc-payer',
      chainId: 91342,
      shortfallWei: 100_000_000_000n,
      env: { GAS_TOPUP_ENABLED: 'true', GAS_TOPUP_PRIVATE_KEY: '0x' + '22'.repeat(32), PRIVATE_KEY: '0x' + '33'.repeat(32), FEE_ETH_USD_RATE: '3000', MERCHANT_GAS_DAILY_CAP_USD: '5', MERCHANT_GAS_PER_MERCHANT_DAILY_USD: '0.3' },
      merchant: { accountId: 'shop' },
      log: { warn() {}, info() {} },
    });
    const capped = fake.db.tables.gas_topups.find((r) => r.status === 'capped');
    assert.equal(capped.chain_id, 91342);
    assert.match(read('lib/gasTopup.js'), /status: 'pending',\s*chain_id: chainId,/);
    assert.match(read('web/lib/gasTopup.ts'), /status: 'pending',\s*chain_id: p\.chainId \?\? null,/);
    assert.match(read('lib/gatorExecute.js'), /chainId: chainId \?\? null,\s*shortfallWei: shortfall,/);
    assert.match(read('web/lib/gatorExecute.ts'), /chainId: args\.chainId \?\? null,\s*shortfallWei: shortfall,/);
  });

  it('the migration adds the columns, backfills GIWA Sepolia, and fails if any merchant row is left without one', () => {
    const sql = read('supabase/migrations/20261212160000_merchant_chain.sql');
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    for (const t of ['api_transactions', 'gas_topups', 'merchant_referrals']) {
      assert.match(sql, new RegExp(`alter table public\\.${t} add column if not exists chain_id integer;`));
    }
    assert.match(sql, /update public\.api_transactions set chain_id = 91342 where source = 'merchant' and chain_id is null;/);
    assert.match(sql, /raise exception 'a merchant row has no chain_id after the backfill'/);
  });

  it('the dashboard shows the pilot below the traction figures', () => {
    const page = read('web/app/dashboard/admin/traction/page.tsx');
    assert.match(page, /<MerchantPilotPanel without=\{pilotWithout\} everyone=\{pilotEveryone\} \/>/);
    assert.match(page, /if \(!\(await isAdminAccount\(db, await getAccountIdFromCookie\(\)\)\)\) notFound\(\);/);
  });
});

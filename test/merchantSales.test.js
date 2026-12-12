/**
 * Merchant Mode slice 7: the sales overview (web/lib/merchantSales.ts,
 * /api/business/sales, the hub's requests section).
 *
 * Pinned: received is what customers paid toward requests in the window less
 * the business fee, partly paid ones included; requests are counted by status;
 * the window is by when a request was made; the filters show all, paid or
 * pending (partly paid and processing count as pending); more requests than
 * are read is said, never silently left out; only the business's own merchant
 * requests count; the route takes only the listed windows and filters.
 *
 * Run: node --test test/merchantSales.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

let S;
before(async () => {
  S = await import('../web/lib/merchantSales.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const ME = 'acc-shop';
const WALLET = '0x' + 'ab'.repeat(20);
const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const ago = (days) => new Date(NOW - days * 24 * 3600e3).toISOString();
let n = 0;

function tx(over = {}) {
  n += 1;
  return {
    id: `req-${n}`,
    platform_id: 'plat-shop',
    kind: 'payment',
    state: 'accepted',
    source: 'merchant',
    amount: '10000000',
    asset: 'TUSD',
    reference: null,
    description: null,
    public_token: 'A'.repeat(21) + String(n % 10),
    merchant_fee_bps: 50,
    received_units: '0',
    overpaid: false,
    expires_at: new Date(NOW + 3600e3).toISOString(),
    created_at: ago(1),
    settled_at: null,
    cancelled_at: null,
    tx_hash: null,
    fee_amount: null,
    ...over,
  };
}

function db(txs, accounts = []) {
  return createFakeSupabase({
    accounts: [{ id: ME, is_business: true, agent_wallet_address: WALLET }, ...accounts],
    api_platforms: [
      { id: 'plat-shop', account_id: ME, wallet_address: WALLET, enabled: true, created_by: 'merchant' },
      { id: 'plat-other', account_id: 'acc-other', wallet_address: '0x' + 'cd'.repeat(20), enabled: true, created_by: 'merchant' },
    ],
    api_transactions: txs,
  }).client;
}

describe('the figures', () => {
  it('received is what was paid less the business fee, partly paid included, with requests counted by status', async () => {
    const o = await S.salesOverview(
      db([
        tx({ state: 'confirmed', received_units: '10000000', fee_amount: '50000' }),
        tx({ received_units: '4000000', fee_amount: '20000' }),
        tx(),
        tx({ state: 'cancelled', cancelled_at: ago(1) }),
        tx({ state: 'expired', received_units: '2000000' }),
        tx({ state: 'submitted' }),
      ]),
      ME,
      { days: 30, filter: 'all' },
      NOW
    );
    assert.equal(o.received, '15.93');
    assert.equal(o.fees, '0.07');
    assert.equal(o.assetLabel, 'tUSD');
    assert.deepEqual(o.counts, { paid: 1, pending: 3, expired: 1, cancelled: 1, failed: 0 });
    assert.equal(o.truncated, false);
    assert.equal(o.requests.length, 6);
  });

  it('counts only requests made in the window, and only the business\'s own merchant requests', async () => {
    const o = await S.salesOverview(
      db([
        tx({ state: 'confirmed', received_units: '10000000', created_at: ago(3) }),
        tx({ state: 'confirmed', received_units: '10000000', created_at: ago(10) }),
        tx({ state: 'confirmed', received_units: '10000000', source: 'api' }),
        tx({ state: 'confirmed', received_units: '10000000', platform_id: 'plat-other' }),
      ]),
      ME,
      { days: 7, filter: 'all' },
      NOW
    );
    assert.equal(o.received, '10');
    assert.equal(o.counts.paid, 1);
  });

  it('filters the list to paid or pending, while the figures cover every request', async () => {
    const rows = [tx({ state: 'confirmed', received_units: '10000000' }), tx({ received_units: '1' }), tx(), tx({ state: 'cancelled', cancelled_at: ago(1) })];
    const paid = await S.salesOverview(db(rows), ME, { days: 30, filter: 'paid' }, NOW);
    assert.deepEqual(paid.requests.map((r) => r.status), ['paid']);
    assert.equal(paid.counts.cancelled, 1, 'the figures are unfiltered');
    const pending = await S.salesOverview(db(rows), ME, { days: 30, filter: 'pending' }, NOW);
    assert.deepEqual(pending.requests.map((r) => r.status).sort(), ['partly_paid', 'pending']);
  });

  it('says when there were more requests than it read', async () => {
    const many = Array.from({ length: S.SALES_MAX + 1 }, () => tx());
    const o = await S.salesOverview(db(many), ME, { days: 90, filter: 'all' }, NOW);
    assert.equal(o.truncated, true);
    assert.equal(o.counts.pending, S.SALES_MAX);
    assert.equal(o.requests.length, 50);
  });

  it('is empty for a business with no requests yet, and refused for an account that is not a business', async () => {
    const fresh = createFakeSupabase({ accounts: [{ id: ME, is_business: true, agent_wallet_address: WALLET }], api_platforms: [], api_transactions: [] }).client;
    const o = await S.salesOverview(fresh, ME, { days: 30, filter: 'all' }, NOW);
    assert.equal(o.received, '0');
    assert.deepEqual(o.requests, []);
    const off = createFakeSupabase({ accounts: [{ id: ME, is_business: false, agent_wallet_address: WALLET }] }).client;
    await assert.rejects(S.salesOverview(off, ME, { days: 30, filter: 'all' }, NOW), { code: 'not_business' });
  });
});

describe('the route and the hub', () => {
  it('reads only the signed-in business\'s, with a listed window and filter', () => {
    const route = read('web/app/api/business/sales/route.ts');
    assert.match(route, /const accountId = await getAccountIdFromCookie\(\);\s*if \(!accountId\) return NextResponse\.json\(\{ error: 'Not logged in' \}, \{ status: 401 \}\);/);
    assert.match(route, /if \(!\(SALES_WINDOWS as readonly number\[\]\)\.includes\(days\) \|\| !\(SALES_FILTERS as readonly string\[\]\)\.includes\(filter\)\) \{/);
    assert.deepEqual([...S.SALES_WINDOWS], [7, 30, 90]);
    assert.deepEqual([...S.SALES_FILTERS], ['all', 'paid', 'pending']);
  });

  it('the hub reads its list and figures from it, and reads them again after a change', () => {
    const hub = read('web/components/MerchantRequests.tsx');
    assert.match(hub, /fetch\(`\/api\/business\/sales\?days=\$\{days\}&filter=\$\{filter\}`, \{ cache: 'no-store' \}\)/);
    assert.equal((hub.match(/await load\(\);/g) || []).length, 2, 'after making and after cancelling');
    assert.doesNotMatch(read('web/app/api/business/requests/route.ts'), /export async function GET/);
  });
});

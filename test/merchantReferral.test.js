/**
 * Merchant Mode slice 9: merchant referrals (lib/merchantReferral.js,
 * web/lib/merchantReferrals.ts, the referral extra in web/lib/merchantPricing.ts,
 * migration 20261212150000_merchant_referrals.sql).
 *
 * Pinned: a referred business qualifies only with Merchant Mode on, a counted
 * and unblocked invite, and enough paid requests from enough distinct payer
 * groups; the business, the referrer, accounts sharing a phone with either,
 * accounts with no phone and outside wallets never count; payers who share a
 * phone are one group; a self-referral never qualifies; a business is
 * recorded once, with its reward fixed then; the referrer's free volume grows
 * by its active grants, up to the cap; the hub counts joined and qualified.
 *
 * Run: node --test test/merchantReferral.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');
const MR = require('../lib/merchantReferral');

let W;
let P;
before(async () => {
  W = await import('../web/lib/merchantReferrals.ts');
  P = await import('../web/lib/merchantPricing.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const SHOP = 'acc-shop';
const REF = 'acc-ref';
const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const quiet = { error() {} };
const wallet = (n) => '0x' + String(n).padStart(2, '0').repeat(20);
const phone = (n) => `+6281200000${String(n).padStart(3, '0')}`;

/**
 * A referred business with `payers` customers (accounts c1..cN, one phone
 * each unless given), and `requests` confirmed requests paid round-robin by
 * them. Anything can be overridden.
 */
function world({ payers = 5, requests = 10, phones = {}, shopBusiness = true, attribution = {}, extraTx = [], extraReceipts = [], extraAccounts = [], extraIdentities = [] } = {}) {
  const accounts = [
    { id: SHOP, is_business: shopBusiness, agent_wallet_address: wallet(90) },
    { id: REF, is_business: false, agent_wallet_address: wallet(91) },
    ...extraAccounts,
  ];
  const identities = [
    { account_id: SHOP, channel: 'telegram', external_id: 't-shop', phone_e164: phone(900) },
    { account_id: REF, channel: 'telegram', external_id: 't-ref', phone_e164: phone(901) },
    ...extraIdentities,
  ];
  for (let i = 1; i <= payers; i += 1) {
    accounts.push({ id: `c${i}`, is_business: false, agent_wallet_address: wallet(i) });
    const own = i in phones ? phones[i] : phone(i);
    if (own) identities.push({ account_id: `c${i}`, channel: 'telegram', external_id: `t-${i}`, phone_e164: own });
  }
  const txs = [];
  const receipts = [];
  for (let i = 1; i <= requests; i += 1) {
    txs.push({ id: `tx-${i}`, platform_id: 'plat-shop', source: 'merchant', state: 'confirmed', chain_id: 91342 });
    receipts.push({ id: `rc-${i}`, transaction_id: `tx-${i}`, payer: wallet(((i - 1) % payers) + 1) });
  }
  return createFakeSupabase({
    accounts,
    channel_identities: identities,
    api_platforms: [{ id: 'plat-shop', account_id: SHOP }],
    api_transactions: [...txs, ...extraTx],
    api_payment_receipts: [...receipts, ...extraReceipts],
    invite_attributions: [{ invitee_account_id: SHOP, inviter_account_id: REF, counted_at: '2026-12-01T00:00:00.000Z', count_blocked_reason: null, ...attribution }],
    merchant_referrals: [],
  });
}
const run = (fake, env = {}) => MR.qualifyMerchantReferrals({ supabase: fake.client, cfg: MR.referralConfig(env), now: NOW, log: quiet });

describe('who qualifies', () => {
  it('a genuine case: 10 paid requests from 5 unlinked payers qualifies, and is recorded once', async () => {
    const fake = world();
    assert.deepEqual(await run(fake, { MERCHANT_REFERRAL_ALLOWANCE_USD: '250' }), { qualified: 1, waiting: 0, failed: 0 });
    const [row] = fake.db.tables.merchant_referrals;
    assert.equal(row.merchant_account_id, SHOP);
    assert.equal(row.referrer_account_id, REF);
    assert.equal(row.paid_requests, 10);
    assert.equal(row.distinct_payers, 5);
    assert.equal(row.allowance_usd_micro, '250000000');
    assert.deepEqual([row.reward_from, row.reward_until], ['2026-12-01', '2027-12-01']);
    assert.deepEqual(await run(fake), { qualified: 0, waiting: 0, failed: 0 }, 'a recorded business is not a candidate again');
    assert.equal(fake.db.tables.merchant_referrals.length, 1);
  });

  it('fewer than 5 distinct payers, or fewer than 10 paid requests, does not qualify', async () => {
    const four = world({ payers: 4, requests: 12 });
    assert.deepEqual(await run(four), { qualified: 0, waiting: 1, failed: 0 });
    const nine = world({ payers: 5, requests: 9 });
    assert.deepEqual(await run(nine), { qualified: 0, waiting: 1, failed: 0 });
  });

  it('linked accounts (sharing a phone) are one payer', async () => {
    // c4 and c5 share c3's phone: three groups, not five.
    const fake = world({ phones: { 4: phone(3), 5: phone(3) } });
    assert.deepEqual(await run(fake), { qualified: 0, waiting: 1, failed: 0 });
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, MR.referralConfig({}));
    assert.equal(a.distinctPayers, 3);
  });

  it('a payer linked to the business or the referrer, or with no phone, does not count', async () => {
    for (const phones of [{ 5: phone(900) }, { 5: phone(901) }, { 5: null }]) {
      const fake = world({ phones });
      assert.deepEqual(await run(fake), { qualified: 0, waiting: 1, failed: 0 }, JSON.stringify(phones));
    }
  });

  it('the business or the referrer paying its own requests does not count', async () => {
    // c5's two requests paid by the business itself and by the referrer instead.
    const fake = world();
    const receipts = fake.db.tables.api_payment_receipts;
    receipts.find((r) => r.id === 'rc-5').payer = wallet(90);
    receipts.find((r) => r.id === 'rc-10').payer = wallet(91);
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, MR.referralConfig({}));
    assert.deepEqual([a.qualifies, a.paidRequests, a.distinctPayers], [false, 8, 4]);
  });

  it('a payment from an outside wallet does not count', async () => {
    const fake = world();
    fake.db.tables.api_payment_receipts.find((r) => r.id === 'rc-5').payer = wallet(77);
    fake.db.tables.api_payment_receipts.find((r) => r.id === 'rc-10').payer = wallet(77);
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, MR.referralConfig({}));
    assert.deepEqual([a.qualifies, a.paidRequests], [false, 8]);
  });

  it('a self-referral, Merchant Mode off, an uncounted or blocked invite never qualify', async () => {
    for (const opts of [
      { attribution: { inviter_account_id: SHOP } },
      { shopBusiness: false },
      { attribution: { counted_at: null } },
      { attribution: { count_blocked_reason: 'phone_spent' } },
    ]) {
      const fake = world(opts);
      assert.deepEqual(await run(fake), { qualified: 0, waiting: 0, failed: 0 }, JSON.stringify(opts));
      assert.equal(fake.db.tables.merchant_referrals.length, 0);
    }
  });

  it('only paid and verified merchant requests count', async () => {
    const fake = world({ requests: 9, extraTx: [{ id: 'tx-api', platform_id: 'plat-shop', source: 'api', state: 'confirmed', chain_id: 91342 }, { id: 'tx-open', platform_id: 'plat-shop', source: 'merchant', state: 'accepted', chain_id: 91342 }], extraReceipts: [{ id: 'rc-api', transaction_id: 'tx-api', payer: wallet(1) }, { id: 'rc-open', transaction_id: 'tx-open', payer: wallet(2) }] });
    assert.deepEqual(await run(fake), { qualified: 0, waiting: 1, failed: 0 });
  });

  it('requests on another chain do not count, and the record names its chain', async () => {
    const other = world();
    for (const t of other.db.tables.api_transactions.slice(0, 2)) t.chain_id = 1;
    assert.deepEqual(await run(other), { qualified: 0, waiting: 1, failed: 0 }, 'only 8 on this chain');
    const here = world();
    await run(here);
    assert.equal(here.db.tables.merchant_referrals[0].chain_id, 91342);
  });

  it('a failed read records nothing and is retried', async () => {
    const fake = world();
    const from = fake.client.from.bind(fake.client);
    fake.client.from = (t) => (t === 'api_payment_receipts' ? { select: () => ({ in: async () => ({ data: null, error: { message: 'down' } }) }) } : from(t));
    assert.deepEqual(await run(fake), { qualified: 0, waiting: 0, failed: 1 });
    assert.equal(fake.db.tables.merchant_referrals.length, 0);
  });

  it('settings default to 10 requests, 5 payers, no allowance, 12 months, and refuse junk', () => {
    const c = MR.referralConfig({});
    assert.deepEqual([c.minPaidRequests, c.minPayers, c.allowanceMicro, c.months], [10, 5, 0n, 12]);
    assert.throws(() => MR.referralConfig({ MERCHANT_REFERRAL_MIN_PAYERS: '0' }), /1 to 1000/);
    assert.throws(() => MR.referralConfig({ MERCHANT_REFERRAL_ALLOWANCE_USD: 'lots' }), /dollar amount/);
  });
});

describe('the referrer\'s reward', () => {
  const grants = (rows) => createFakeSupabase({ merchant_referrals: rows, accounts: [{ id: REF }], api_transactions: [], invite_attributions: [] }).client;
  const grant = (over) => ({ referrer_account_id: REF, allowance_usd_micro: '250000000', reward_from: '2026-12-01', reward_until: '2027-12-01', ...over });

  it('adds every grant whose months cover this one, up to the cap', async () => {
    const db = grants([grant({ merchant_account_id: 'm1' }), grant({ merchant_account_id: 'm2' }), grant({ merchant_account_id: 'm3', reward_from: '2025-01-01', reward_until: '2026-01-01' }), grant({ merchant_account_id: 'm4', reward_from: '2027-01-01', reward_until: '2028-01-01' })]);
    assert.equal(await W.referralExtraUnits(db, REF, NOW, {}), 500_000_000n);
    assert.equal(await W.referralExtraUnits(db, REF, NOW, { MERCHANT_REFERRAL_ALLOWANCE_CAP_USD: '300' }), 300_000_000n);
    assert.equal(await W.referralExtraUnits(db, 'someone-else', NOW, {}), 0n);
  });

  it('makes a request free that the base allowance alone would charge', async () => {
    const db = grants([grant({ merchant_account_id: 'm1' })]);
    const FEES = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: '0x' + '42'.repeat(20), FEE_MERCHANT_BPS: '50' };
    assert.deepEqual(await P.merchantFeeFor(db, REF, 'plat-ref', 100_000_000n, NOW, FEES), { bps: 0, reason: 'allowance' });
    assert.deepEqual(await P.merchantFeeFor(db, REF, 'plat-ref', 300_000_000n, NOW, FEES), { bps: 50, reason: 'fee' });
  });

  it('the hub counts businesses that joined and those that qualified', async () => {
    const db = createFakeSupabase({
      accounts: [{ id: 'b1', is_business: true }, { id: 'b2', is_business: true }, { id: 'p1', is_business: false }],
      invite_attributions: [
        { invitee_account_id: 'b1', inviter_account_id: REF },
        { invitee_account_id: 'b2', inviter_account_id: REF },
        { invitee_account_id: 'p1', inviter_account_id: REF },
      ],
      merchant_referrals: [grant({ merchant_account_id: 'b1' })],
    }).client;
    assert.deepEqual(await W.referredCounts(db, REF), { joined: 2, qualified: 1 });
  });
});

describe('wiring', () => {
  it('runs from the bot, next to the rewards worker', () => {
    assert.match(read('index.js'), /startRewardsWorker\(\{ supabase \}\);[\s\S]{0,200}startMerchantReferralWorker\(\{ supabase \}\);/);
  });

  it('the table: one row per business, never self, service role only', () => {
    const sql = read('supabase/migrations/20261212150000_merchant_referrals.sql');
    assert.match(sql, /merchant_account_id uuid primary key references public\.accounts \(id\)/);
    assert.match(sql, /check \(merchant_account_id <> referrer_account_id\)/);
    assert.match(sql, /revoke all on table public\.merchant_referrals from public, anon, authenticated;/);
    assert.match(sql, /raise exception 'merchant_referrals is readable by anon'/);
  });
});

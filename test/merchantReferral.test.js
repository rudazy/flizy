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
// Made up for the tests; the real key is a VPS setting only.
const KEY = 'test-only-hmac-key-0123456789abcdef';
/** The referral settings, with the payer key every run needs. */
const config = (env = {}) => MR.referralConfig({ MERCHANT_REFERRAL_HMAC_KEY: KEY, ...env });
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
  return withRecorder(createFakeSupabase({
    accounts,
    channel_identities: identities,
    api_platforms: [{ id: 'plat-shop', account_id: SHOP }],
    api_transactions: [...txs, ...extraTx],
    api_payment_receipts: [...receipts, ...extraReceipts],
    invite_attributions: [{ invitee_account_id: SHOP, inviter_account_id: REF, counted_at: '2026-12-01T00:00:00.000Z', count_blocked_reason: null, ...attribution }],
    merchant_referrals: [],
    merchant_referral_payers: [],
  }));
}

/**
 * record_merchant_referral as the migration writes it: nothing when the
 * business is already recorded, otherwise the referral and its payers together.
 */
function withRecorder(fake) {
  const rpc = fake.client.rpc.bind(fake.client);
  fake.client.rpc = async (name, args) => {
    if (name !== 'record_merchant_referral') return rpc(name, args);
    const t = fake.db.tables;
    if (!Array.isArray(args.p_payers) || !args.p_payers.length) return { data: null, error: { message: 'payers must be a non-empty array' } };
    if (t.merchant_referrals.some((r) => r.merchant_account_id === args.p_referral.merchant_account_id)) return { data: false, error: null };
    t.merchant_referrals.push({ ...args.p_referral });
    for (const p of args.p_payers) {
      t.merchant_referral_payers.push({ merchant_account_id: args.p_referral.merchant_account_id, referrer_account_id: args.p_referral.referrer_account_id, payer_account_id: p.payer_account_id, payer_key: p.payer_key, qualified_at: args.p_referral.qualified_at });
    }
    return { data: true, error: null };
  };
  return fake;
}
const run = (fake, env = {}) => MR.qualifyMerchantReferrals({ supabase: fake.client, cfg: config(env), now: NOW, log: quiet });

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
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, config({}));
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
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, config({}));
    assert.deepEqual([a.qualifies, a.paidRequests, a.distinctPayers], [false, 8, 4]);
  });

  it('a payment from an outside wallet does not count', async () => {
    const fake = world();
    fake.db.tables.api_payment_receipts.find((r) => r.id === 'rc-5').payer = wallet(77);
    fake.db.tables.api_payment_receipts.find((r) => r.id === 'rc-10').payer = wallet(77);
    const a = await MR.assessMerchant(fake.client, { merchantId: SHOP, referrerId: REF }, config({}));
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
    const c = config({});
    assert.deepEqual([c.minPaidRequests, c.minPayers, c.allowanceMicro, c.months], [10, 5, 0n, 12]);
    assert.throws(() => config({ MERCHANT_REFERRAL_MIN_PAYERS: '0' }), /1 to 1000/);
    assert.throws(() => config({ MERCHANT_REFERRAL_ALLOWANCE_USD: 'lots' }), /dollar amount/);
  });
});

describe('shell businesses: one referrer reusing the same payers', () => {
  /**
   * Another referred business in the same world: its own phone, platform and
   * counted invite, with 10 paid requests from the given wallets in turn.
   */
  function addShop(fake, { id, referrer = REF, wallets, phoneN }) {
    const t = fake.db.tables;
    t.accounts.push({ id, is_business: true, agent_wallet_address: '0x' + id.replace(/\W/g, '').padEnd(40, '0').slice(0, 40) });
    t.channel_identities.push({ account_id: id, channel: 'telegram', external_id: `t-${id}`, phone_e164: phone(phoneN) });
    t.api_platforms.push({ id: `plat-${id}`, account_id: id });
    t.invite_attributions.push({ invitee_account_id: id, inviter_account_id: referrer, counted_at: '2026-12-01T00:00:00.000Z', count_blocked_reason: null });
    for (let i = 1; i <= 10; i += 1) {
      t.api_transactions.push({ id: `${id}-tx-${i}`, platform_id: `plat-${id}`, source: 'merchant', state: 'confirmed', chain_id: 91342 });
      t.api_payment_receipts.push({ id: `${id}-rc-${i}`, transaction_id: `${id}-tx-${i}`, payer: wallets[(i - 1) % wallets.length] });
    }
  }
  const same = [1, 2, 3, 4, 5].map(wallet);
  const runAt = (fake, days = 0) => MR.qualifyMerchantReferrals({ supabase: fake.client, cfg: config({}), now: NOW + days * 86_400_000, log: quiet });

  it('a second business of the same referrer, paid by the same five payers, does not qualify', async () => {
    const fake = world();
    addShop(fake, { id: 'shell', wallets: same, phoneN: 950 });
    assert.deepEqual(await runAt(fake), { qualified: 1, waiting: 1, failed: 0 }, 'one of the two, in the same run');
    assert.deepEqual(fake.db.tables.merchant_referrals.map((r) => r.merchant_account_id), [SHOP]);
    // Still not later: the same referrer can never reuse a payer.
    assert.deepEqual(await runAt(fake, 400), { qualified: 0, waiting: 1, failed: 0 });
  });

  it('nor does one where only some payers are reused, if too few fresh ones remain', async () => {
    const fake = world();
    await runAt(fake);
    addShop(fake, { id: 'shell', wallets: [wallet(1), wallet(2), wallet(3), wallet(6), wallet(7)], phoneN: 950 });
    for (const n of [6, 7]) {
      fake.db.tables.accounts.push({ id: `c${n}`, is_business: false, agent_wallet_address: wallet(n) });
      fake.db.tables.channel_identities.push({ account_id: `c${n}`, channel: 'telegram', external_id: `t-${n}`, phone_e164: phone(n) });
    }
    const a = await MR.assessMerchant(fake.client, { merchantId: 'shell', referrerId: REF }, config({}), NOW);
    assert.deepEqual([a.qualifies, a.paidRequests, a.distinctPayers], [false, 4, 2], 'only the requests paid by c6 and c7 count');
  });

  it('a payer on a new account with the same phone is still the same payer', async () => {
    const fake = world();
    await runAt(fake);
    // c1 to c5 come back as new accounts on the same phones, with new wallets.
    for (let n = 1; n <= 5; n += 1) {
      fake.db.tables.accounts.push({ id: `again${n}`, is_business: false, agent_wallet_address: wallet(40 + n) });
      fake.db.tables.channel_identities.push({ account_id: `again${n}`, channel: 'whatsapp', external_id: `w-${n}`, phone_e164: phone(n) });
    }
    addShop(fake, { id: 'shell', wallets: [41, 42, 43, 44, 45].map(wallet), phoneN: 950 });
    assert.deepEqual(await runAt(fake), { qualified: 0, waiting: 1, failed: 0 });
  });

  it('the same five payers count for another referrer\'s business only once the 90 days have passed', async () => {
    const fake = world();
    fake.db.tables.accounts.push({ id: 'ref2', is_business: false, agent_wallet_address: wallet(92) });
    fake.db.tables.channel_identities.push({ account_id: 'ref2', channel: 'telegram', external_id: 't-ref2', phone_e164: phone(902) });
    await runAt(fake);
    addShop(fake, { id: 'other', referrer: 'ref2', wallets: same, phoneN: 951 });
    assert.deepEqual(await runAt(fake, 89), { qualified: 0, waiting: 1, failed: 0 }, 'inside the cooldown');
    assert.deepEqual(await runAt(fake, 91), { qualified: 1, waiting: 0, failed: 0 }, 'after it');
    assert.equal(fake.db.tables.merchant_referrals.find((r) => r.merchant_account_id === 'other').referrer_account_id, 'ref2');
  });

  it('the cooldown is a setting', async () => {
    const fake = world();
    fake.db.tables.accounts.push({ id: 'ref2', is_business: false, agent_wallet_address: wallet(92) });
    await runAt(fake);
    addShop(fake, { id: 'other', referrer: 'ref2', wallets: same, phoneN: 951 });
    const cfg = config({ MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS: '30' });
    assert.deepEqual(await MR.qualifyMerchantReferrals({ supabase: fake.client, cfg, now: NOW + 31 * 86_400_000, log: quiet }), { qualified: 1, waiting: 0, failed: 0 });
    assert.equal(config({}).payerCooldownDays, 90);
    assert.throws(() => config({ MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS: '0' }), /1 to 3650/);
  });

  it('a genuine second business of the same referrer, with its own payers, still qualifies', async () => {
    const fake = world();
    for (let n = 11; n <= 15; n += 1) {
      fake.db.tables.accounts.push({ id: `c${n}`, is_business: false, agent_wallet_address: wallet(n) });
      fake.db.tables.channel_identities.push({ account_id: `c${n}`, channel: 'telegram', external_id: `t-${n}`, phone_e164: phone(n) });
    }
    addShop(fake, { id: 'second', wallets: [11, 12, 13, 14, 15].map(wallet), phoneN: 950 });
    assert.deepEqual(await runAt(fake), { qualified: 2, waiting: 0, failed: 0 });
  });

  it('the payers that counted are kept as a keyed hash of the phone, never the number or a plain hash', async () => {
    const crypto = require('node:crypto');
    const { normalizePhoneNumber } = require('../lib/phone');
    const stored = (n) => normalizePhoneNumber(phone(n));
    const fake = world();
    await runAt(fake);
    const rows = fake.db.tables.merchant_referral_payers;
    assert.equal(rows.length, 5);
    for (const r of rows) {
      assert.match(r.payer_key, /^[0-9a-f]{64}$/);
      assert.equal(r.merchant_account_id, SHOP);
      assert.equal(r.referrer_account_id, REF);
    }
    const keys = rows.map((r) => r.payer_key).sort();
    const hmac = [1, 2, 3, 4, 5].map((n) => crypto.createHmac('sha256', KEY).update(stored(n)).digest('hex')).sort();
    const plain = [1, 2, 3, 4, 5].map((n) => crypto.createHash('sha256').update(stored(n)).digest('hex'));
    assert.deepEqual(keys, hmac, 'HMAC-SHA256 under the key');
    assert.ok(plain.every((p) => !keys.includes(p)), 'not a plain SHA-256, which anyone could reverse');
    assert.ok(!JSON.stringify(rows).includes('+62812'), 'no phone number stored');
  });

  it('a different key does not recognise payers recorded under the old one', async () => {
    const fake = world();
    await runAt(fake);
    addShop(fake, { id: 'shell', wallets: same, phoneN: 950 });
    const other = MR.referralConfig({ MERCHANT_REFERRAL_HMAC_KEY: 'another-test-only-key-0123456789ab' });
    const a = await MR.assessMerchant(fake.client, { merchantId: 'shell', referrerId: REF }, other, NOW);
    assert.equal(a.qualifies, true, 'why the key is set once and kept');
  });

  it('without the key, the worker does not run, and a key too short to be one is refused at start', async () => {
    const warned = [];
    assert.equal(MR.startMerchantReferralWorker({ supabase: null, env: {}, log: { warn: (t) => warned.push(t) } }), null);
    assert.match(warned.join('\n'), /MERCHANT_REFERRAL_HMAC_KEY is not set/);
    await assert.rejects(MR.qualifyMerchantReferrals({ supabase: null, cfg: MR.referralConfig({}), log: quiet }), /MERCHANT_REFERRAL_HMAC_KEY is not set/);
    assert.throws(() => MR.referralConfig({ MERCHANT_REFERRAL_HMAC_KEY: 'short' }), /at least 32 characters/);
  });

  it('the migration: one row per business and payer, written with the referral, service role only', () => {
    const sql = read('supabase/migrations/20261212170000_merchant_referral_payers.sql');
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    assert.match(sql, /primary key \(merchant_account_id, payer_key\)/);
    assert.match(sql, /check \(payer_key ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    assert.match(sql, /on conflict \(merchant_account_id\) do nothing;\s*if not found then\s*return false;/);
    assert.match(sql, /revoke all on function public\.record_merchant_referral\(jsonb, jsonb\) from public, anon, authenticated;/);
    assert.match(sql, /raise exception 'record_merchant_referral is callable by anon'/);
    assert.match(read('lib/merchantReferral.js'), /supabase\.rpc\('record_merchant_referral'/);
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

/**
 * Merchant Mode slice 3: order requests on Flizy Pay API checkouts
 * (web/lib/merchantRequests.ts, /api/business/requests, /pay/o/[token],
 * migration 20261211140000_merchant_requests.sql).
 *
 * Pinned: what a merchant may send (amount, order number, description, how
 * long); the share token is 128 random bits; each state reads as the merchant
 * and customer see it, partly paid, overpaid and refund due included; a
 * request uses the account's platform or a new merchant one, only for a
 * business, only with its own wallet; the fee is fixed when the request is
 * made; a merchant sees and cancels only its own, and only pending ones; the
 * share link finds merchant requests only; the Developers tab neither shows a
 * merchant platform nor refuses to upgrade it; the API, the Developers tab and
 * the traction stats leave merchant requests out; the routes check the
 * session, the site's origin and the cap; and the migration holds the rules.
 *
 * Run: node --test test/merchantRequests.test.js
 */

const { describe, it, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

let MR;
let AP;
before(async () => {
  MR = await import('../web/lib/merchantRequests.ts');
  AP = await import('../web/lib/apiPlatforms.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const ME = 'acc-shop';
const OTHER = 'acc-other';
const WALLET = '0x' + 'ab'.repeat(20);
const FUTURE = new Date(Date.now() + 3600e3).toISOString();
const PAST = new Date(Date.now() - 3600e3).toISOString();

const FEE_ENV = ['FEES_ENABLED', 'FEE_TREASURY_ADDRESS', 'FEE_MERCHANT_BPS', 'CHECKOUT_QUOTE_SIGNER_KEY'];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(FEE_ENV.map((k) => [k, process.env[k]]));
  for (const k of FEE_ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of FEE_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** The fake database, with api_transition as the database runs it for a cancel. */
function world({ accounts = [], platforms = [], txs = [] } = {}) {
  const fake = createFakeSupabase({
    accounts: [{ id: ME, is_business: true, agent_wallet_address: WALLET, business_name: 'Ada Kitchen', username: 'ada' }, ...accounts],
    api_platforms: platforms,
    api_transactions: txs,
  });
  const client = {
    from: (t) => fake.client.from(t),
    rpc: async (name, args) => {
      if (name !== 'api_transition') return fake.client.rpc(name, args);
      const row = fake.db.tables.api_transactions.find((r) => r.id === args.p_transaction_id);
      if (!row || row.state !== 'accepted' || args.p_to_state !== 'cancelled') return { data: null, error: { message: 'not allowed' } };
      row.state = 'cancelled';
      row.cancelled_at = new Date().toISOString();
      return { data: null, error: null };
    },
  };
  return { fake, client, txs: () => fake.db.tables.api_transactions, platforms: () => fake.db.tables.api_platforms };
}

function tx(over = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    platform_id: 'plat-shop',
    kind: 'payment',
    state: 'accepted',
    source: 'merchant',
    amount: '10000000',
    asset: 'TUSD',
    reference: 'ORD-1',
    description: 'Two plates',
    public_token: 'A'.repeat(22),
    merchant_fee_bps: 0,
    received_units: '0',
    overpaid: false,
    expires_at: FUTURE,
    created_at: new Date().toISOString(),
    settled_at: null,
    cancelled_at: null,
    tx_hash: null,
    fee_amount: null,
    ...over,
  };
}

describe('what a merchant sends', () => {
  it('takes an amount, an order number, a description and how long, with a 72 hour default', () => {
    const r = MR.parseNewRequest({ amount: '10.5', reference: '  ORD-1024 ', description: 'two  plates', expiresInHours: 24 });
    assert.deepEqual(r, { amountUnits: 10_500_000n, reference: 'ORD-1024', description: 'two plates', expiresInHours: 24 });
    assert.equal(MR.parseNewRequest({ amount: '1' }).expiresInHours, 72);
    assert.equal(MR.parseNewRequest({ amount: '1', reference: '' }).reference, null);
  });

  it('refuses a bad amount, long text, special characters and a deadline out of range', () => {
    for (const amount of ['0', '-1', '1e3', '1.1234567', 'abc', '', '1000001']) {
      assert.throws(() => MR.parseNewRequest({ amount }), { code: 'amount' }, amount);
    }
    assert.throws(() => MR.parseNewRequest({ amount: '1', reference: 'x'.repeat(41) }), { code: 'reference' });
    assert.throws(() => MR.parseNewRequest({ amount: '1', description: 'x'.repeat(141) }), { code: 'description' });
    assert.throws(() => MR.parseNewRequest({ amount: '1', reference: 'ORD‮1' }), { code: 'characters' });
    for (const expiresInHours of [0, 169, 1.5, 'soon']) {
      assert.throws(() => MR.parseNewRequest({ amount: '1', expiresInHours }), { code: 'expiry' }, String(expiresInHours));
    }
  });

  it('gets a share token of 128 random bits', () => {
    const seen = new Set();
    for (let i = 0; i < 50; i += 1) {
      const t = MR.newShareToken();
      assert.match(t, /^[A-Za-z0-9_-]{22}$/);
      seen.add(t);
    }
    assert.equal(seen.size, 50);
    assert.equal(Buffer.from(MR.newShareToken(), 'base64url').length, 16);
  });
});

describe('where a request stands', () => {
  it('reads each state as the merchant and the customer see it', () => {
    const s = (over) => MR.requestStatus({ state: 'accepted', received_units: '0', expires_at: FUTURE, ...over });
    assert.equal(s({}), 'pending');
    assert.equal(s({ received_units: '4000000' }), 'partly_paid');
    assert.equal(s({ expires_at: PAST }), 'expired', 'past its time before the watcher moves it');
    assert.equal(s({ state: 'submitted' }), 'processing');
    assert.equal(s({ state: 'confirmed' }), 'paid');
    assert.equal(s({ state: 'expired' }), 'expired');
    assert.equal(s({ state: 'cancelled' }), 'cancelled');
    assert.equal(s({ state: 'failed' }), 'failed');
  });

  it('shows an overpayment to return, and a part paid on an expired request to refund', () => {
    const over = MR.requestView(tx({ state: 'confirmed', received_units: '12500000', overpaid: true, settled_at: FUTURE }));
    assert.equal(over.status, 'paid');
    assert.equal(over.excess, '2.5');
    assert.equal(over.refundDue, false);
    const part = MR.requestView(tx({ state: 'expired', received_units: '4000000' }));
    assert.equal(part.refundDue, true);
    assert.equal(part.received, '4.0');
    assert.equal(MR.requestView(tx()).excess, null);
  });
});

describe('making a request', () => {
  it('uses a new merchant platform with the account\'s own wallet, and fixes no fee while fees are off', async () => {
    const w = world();
    const r = await MR.createRequest(w.client, ME, MR.parseNewRequest({ amount: '10', reference: 'ORD-1', description: 'rice' }), null);
    const [p] = w.platforms();
    assert.equal(p.created_by, 'merchant');
    assert.equal(p.wallet_address, WALLET);
    assert.equal(p.enabled, true);
    const row = w.txs()[0];
    assert.equal(row.source, 'merchant');
    assert.equal(row.kind, 'payment');
    assert.equal(row.key_id, null, 'never an API key');
    assert.equal(row.asset, 'TUSD');
    assert.equal(row.amount, '10000000');
    assert.match(row.invoice_id, /^0x[0-9a-f]{64}$/);
    assert.match(row.public_token, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(row.merchant_fee_bps, 0);
    assert.equal(r.status, 'pending');
    assert.equal(r.feeBps, 0);
  });

  it('fixes the merchant fee in force when it is made', async () => {
    process.env.FEES_ENABLED = 'true';
    process.env.FEE_TREASURY_ADDRESS = '0x' + '42'.repeat(20);
    process.env.FEE_MERCHANT_BPS = '50';
    const w = world();
    await MR.createRequest(w.client, ME, MR.parseNewRequest({ amount: '10' }), null);
    assert.equal(w.txs()[0].merchant_fee_bps, 50);
  });

  it('uses the account\'s developer platform when it has one, and refuses one paused or paying elsewhere', async () => {
    const w = world({ platforms: [{ id: 'plat-dev', account_id: ME, wallet_address: WALLET, enabled: true, created_by: 'owner' }] });
    await MR.createRequest(w.client, ME, MR.parseNewRequest({ amount: '1' }), null);
    assert.equal(w.platforms().length, 1);
    assert.equal(w.txs()[0].platform_id, 'plat-dev');
    const paused = world({ platforms: [{ id: 'plat-dev', account_id: ME, wallet_address: WALLET, enabled: false, created_by: 'owner' }] });
    await assert.rejects(MR.createRequest(paused.client, ME, MR.parseNewRequest({ amount: '1' }), null), { code: 'unavailable' });
    const elsewhere = world({ platforms: [{ id: 'plat-dev', account_id: ME, wallet_address: '0x' + 'cd'.repeat(20), enabled: true, created_by: 'owner' }] });
    await assert.rejects(MR.createRequest(elsewhere.client, ME, MR.parseNewRequest({ amount: '1' }), null), { code: 'unavailable' });
    assert.equal(elsewhere.txs().length, 0);
  });

  it('is only for a business with a wallet', async () => {
    const off = world({ accounts: [{ id: OTHER, is_business: false, agent_wallet_address: WALLET }] });
    await assert.rejects(MR.createRequest(off.client, OTHER, MR.parseNewRequest({ amount: '1' }), null), { code: 'not_business' });
    const noWallet = world({ accounts: [{ id: OTHER, is_business: true, agent_wallet_address: null }] });
    await assert.rejects(MR.createRequest(noWallet.client, OTHER, MR.parseNewRequest({ amount: '1' }), null), { code: 'no_wallet' });
  });
});

describe('a merchant\'s own requests', () => {
  const shop = { id: 'plat-shop', account_id: ME, wallet_address: WALLET, enabled: true, created_by: 'merchant' };
  const other = { id: 'plat-other', account_id: OTHER, wallet_address: '0x' + 'cd'.repeat(20), enabled: true, created_by: 'merchant' };
  const others = [{ id: OTHER, is_business: true, agent_wallet_address: '0x' + 'cd'.repeat(20) }];

  it('lists only its merchant requests, not its API checkouts or another business\'s', async () => {
    const w = world({
      accounts: others,
      platforms: [shop, other],
      txs: [tx(), tx({ id: '22222222-2222-4222-8222-222222222222', source: 'api', public_token: null }), tx({ id: '33333333-3333-4333-8333-333333333333', platform_id: 'plat-other' })],
    });
    // The hub's list comes from the sales overview (web/lib/merchantSales.ts).
    const { salesOverview } = await import('../web/lib/merchantSales.ts');
    const list = (await salesOverview(w.client, ME, { days: 30, filter: 'all' })).requests;
    assert.deepEqual(list.map((r) => r.id), ['11111111-1111-4111-8111-111111111111']);
  });

  it('cancels a pending one, and nothing else', async () => {
    const w = world({ accounts: others, platforms: [shop, other], txs: [tx(), tx({ id: '33333333-3333-4333-8333-333333333333', platform_id: 'plat-other' })] });
    const done = await MR.cancelRequest(w.client, ME, '11111111-1111-4111-8111-111111111111');
    assert.equal(done.status, 'cancelled');
    await assert.rejects(MR.cancelRequest(w.client, ME, '11111111-1111-4111-8111-111111111111'), { code: 'not_pending' }, 'already cancelled');
    await assert.rejects(MR.cancelRequest(w.client, ME, '33333333-3333-4333-8333-333333333333'), { code: 'not_found' }, 'another business\'s');
    assert.equal(w.txs()[1].state, 'accepted');
    await assert.rejects(MR.cancelRequest(w.client, ME, 'not-an-id'), { code: 'not_found' });
  });

  it('never cancels one partly paid, expired or paid', async () => {
    for (const over of [{ received_units: '1' }, { expires_at: PAST }, { state: 'confirmed' }]) {
      const w = world({ platforms: [shop], txs: [tx(over)] });
      await assert.rejects(MR.cancelRequest(w.client, ME, '11111111-1111-4111-8111-111111111111'), { code: 'not_pending' }, JSON.stringify(over));
    }
  });

  it('the share link finds a merchant request by its token only', async () => {
    const w = world({ platforms: [shop], txs: [tx(), tx({ id: '22222222-2222-4222-8222-222222222222', source: 'api', public_token: 'B'.repeat(22) })] });
    const found = await MR.requestByToken(w.client, 'A'.repeat(22));
    assert.equal(found.checkoutId, '11111111-1111-4111-8111-111111111111');
    assert.equal(found.platformAccountId, ME);
    assert.equal(await MR.requestByToken(w.client, 'B'.repeat(22)), null, 'an API checkout is not a merchant request');
    assert.equal(await MR.requestByToken(w.client, '../../x'), null);
    assert.equal(await MR.requestByToken(w.client, 'C'.repeat(22)), null);
  });
});

describe('the Developers tab and a merchant platform', () => {
  it('shows none until the owner accepts the API terms, then upgrades it in place', async () => {
    const fake = createFakeSupabase({ api_platforms: [{ id: 'plat-shop', account_id: ME, display_name: 'Ada Kitchen', wallet_address: WALLET, enabled: true, created_by: 'merchant' }] });
    assert.equal(await AP.platformForAccount(fake.client, ME), null);
    const db = {
      from: (t) => {
        const q = fake.client.from(t);
        if (t === 'api_platforms') {
          // The unique account_id the database enforces.
          q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }) }) });
        }
        return q;
      },
    };
    const p = await AP.createPlatform(db, { id: ME, wallet: WALLET }, { name: 'Ada API', acceptTerms: true });
    assert.equal(p.id, 'plat-shop');
    assert.equal(fake.db.tables.api_platforms[0].created_by, 'owner');
    assert.ok(fake.db.tables.api_platforms[0].terms_accepted_at);
    assert.equal((await AP.platformForAccount(fake.client, ME)).id, 'plat-shop');
  });
});

describe('what leaves merchant requests out', () => {
  it('the API, the Developers tab and the traction stats', () => {
    assert.match(read('web/app/api/v1/payments/route.ts'), /\.eq\('kind', 'payment'\)\s*\/\/ Merchant Mode requests are the business's, not the API's\.\s*\.not\('source', 'eq', 'merchant'\)/);
    assert.match(read('web/app/api/v1/payments/[id]/route.ts'), /\.eq\('kind', 'payment'\)\s*\.not\('source', 'eq', 'merchant'\)/);
    assert.match(read('web/app/api/developers/route.ts'), /\.eq\('kind', 'payment'\)\.not\('source', 'eq', 'merchant'\)/);
    assert.match(read('web/lib/tractionData.ts'), /select\('platform_id, kind, state, created_at'\)\.not\('source', 'eq', 'merchant'\)/);
  });
});

describe('the routes and the page', () => {
  it('make and cancel only for the session\'s own business, from the site, capped', () => {
    const create = read('web/app/api/business/requests/route.ts');
    const post = create.slice(create.indexOf('export async function POST('));
    assert.match(post, /rejectIfCrossOrigin\(req\)[\s\S]*?getAccountIdFromCookie\(\)[\s\S]*?parseNewRequest\([\s\S]*?takeAccountAttempt\(db, accountId, 'requests'\)[\s\S]*?receiver = receiverForNewCheckout\(\);[\s\S]*?createRequest\(db, accountId, parsed, receiver\)/);
    const cancel = read('web/app/api/business/requests/[id]/cancel/route.ts');
    assert.match(cancel, /rejectIfCrossOrigin\(req\)[\s\S]*?getAccountIdFromCookie\(\)[\s\S]*?cancelRequest\(getSupabase\(\), accountId,/);
  });

  it('the request page shows no wallet address or contact, and says no fee and testnet', () => {
    const page = read('web/app/pay/o/[token]/page.tsx');
    const view = read('web/components/MerchantRequestView.tsx');
    const code = (page + view).split('\n').filter((l) => !/^\s*(\*|\/\*\*|\/\/)/.test(l)).join('\n');
    assert.doesNotMatch(code, /wallet_address|payee|contact|agent_wallet/);
    assert.match(view, /t\('req\.noFee'\)/);
    assert.match(view, /t\('req\.testnet', \{ network \}\)/);
  });
});

describe('the migration', () => {
  const sql = read('supabase/migrations/20261211140000_merchant_requests.sql');

  it('adds cancelled, reachable only from accepted, and writes no webhook for a merchant request', () => {
    assert.match(sql, /'refund_pending', 'refunded', 'cancelled'/);
    assert.match(sql, /when 'accepted' then array\['queued', 'submitted', 'expired', 'failed', 'cancelled'\]/);
    assert.match(sql, /if tx_source = 'merchant' then\s*return null;\s*end if;/);
    assert.match(sql, /if tx\.source <> 'merchant' then\s*insert into public\.api_webhook_events/);
  });

  it('records a payment on a cancelled request without marking it paid', () => {
    assert.match(sql, /elsif tx\.state = 'cancelled' then\s*ev_type := 'payment\.received_after_cancel';\s*outcome := 'after_cancel';/);
    // Only an accepted request settles.
    assert.match(sql, /if tx\.state = 'accepted' and total >= tx\.amount::numeric then/);
  });

  it('keeps the share token, reference and description in shape', () => {
    assert.match(sql, /check \(public_token is null or public_token ~ '\^\[A-Za-z0-9_-\]\{22\}\$'\)/);
    assert.match(sql, /check \(description is null or char_length\(description\) <= 140\)/);
    assert.match(sql, /\(reference is null or char_length\(reference\) <= 40\)/);
    assert.match(sql, /create unique index if not exists api_transactions_public_token_idx/);
    assert.match(sql, /check \(\(state = 'cancelled'\) = \(cancelled_at is not null\)\)/);
  });
});

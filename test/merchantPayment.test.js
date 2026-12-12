/**
 * Merchant Mode slice 4: paying a request and verifying it
 * (web/lib/checkoutQuote.ts and lib/api/checkoutQuote.js fixedFeeUnits, both
 * checkout loaders, the pay and quote routes, the payment watcher's expiry,
 * the request page, migration 20261212120000_merchant_one_tx.sql).
 *
 * Pinned: a merchant request's fee is the rate fixed when it was made, the same
 * on the site and in chat, whatever the fee settings say now; an API checkout
 * still uses the live settings; every quote passes the fixed rate; a merchant
 * request past its deadline takes no new payment but stays open for a grace to
 * one already under way, while an API checkout expires at once; the request
 * page pays in place for a customer, sends a signed-out visitor to sign up or
 * log in and back, gives test funds in one tap, and never offers the business
 * its own request; and one transaction settles one merchant request.
 *
 * Run: node --test test/merchantPayment.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WEB_LIB = pathToFileURL(path.join(ROOT, 'web', 'lib') + path.sep).href;
// Next resolves extensionless relative imports inside web/lib; plain node does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || '';
    if (parent.startsWith(WEB_LIB) && specifier.startsWith('.') && !path.extname(specifier)) {
      const candidate = new URL(`${specifier}.ts`, parent);
      if (fs.existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const BQ = require('../lib/api/checkoutQuote');
const BP = require('../lib/api/checkoutPay');
const PW = require('../lib/api/paymentWatcher');
let WQ;
let WC;
before(async () => {
  WQ = await import('../web/lib/checkoutQuote.ts');
  WC = await import('../web/lib/checkout.ts');
});

const FEES_ON = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: '0x' + '42'.repeat(20), FEE_MERCHANT_BPS: '50' };

describe('a merchant request\'s fee', () => {
  it('is the fixed rate of what is paid, rounded up and capped, the same on the site and in chat', () => {
    for (const [units, bps, fee] of [
      [10_000_000n, 0, 0n],
      [10_000_000n, 50, 50_000n],
      [1n, 50, 0n], // rounds up to 1, then the cap (a tenth of the amount) is 0
      [1_000_001n, 50, 5_001n],
      [10_000_000n, 1000, 1_000_000n],
    ]) {
      assert.equal(WQ.fixedFeeUnits(units, bps), fee, `${units} at ${bps}`);
      assert.equal(BQ.fixedFeeUnits(units, bps), fee, `bot ${units} at ${bps}`);
    }
    for (const bad of [-1, 1001, 1.5]) {
      assert.throws(() => WQ.fixedFeeUnits(1n, bad));
      assert.throws(() => BQ.fixedFeeUnits(1n, bad));
    }
  });

  it('ignores the fee settings in force now, which an API checkout still follows', async () => {
    const p = { provider: {}, asset: 'TUSD', amountUnits: 10_000_000n, flzPool: { flz: '0x' + '1'.repeat(40), pair: '0x' + '2'.repeat(40) }, env: FEES_ON };
    assert.equal(await WQ.checkoutFeeUnits({ ...p, fixedBps: 0 }), 0n, 'made fee-free, stays fee-free');
    assert.equal(await BQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 10_000_000n, chainKey: 'giwa_sepolia', env: FEES_ON, fixedBps: 0 }), 0n);
    assert.equal(await WQ.checkoutFeeUnits({ ...p, fixedBps: 50, env: {} }), 50_000n, 'made with a fee, keeps it with fees off now');
    assert.equal(await WQ.checkoutFeeUnits({ ...p, env: FEES_ON }), 50_000n, 'an API checkout: the live merchant fee, 0.5% of 10 tUSD');
    assert.equal(await WQ.checkoutFeeUnits({ ...p, env: {} }), 0n, 'and none with fees off');
  });

  it('is read by both checkout loaders for merchant requests only, and passed by every quote', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const row = { id, platform_id: 'p1', kind: 'payment', state: 'accepted', amount: '10000000', asset: 'TUSD', received_units: '0', overpaid: false, invoice_id: '0x' + 'a'.repeat(64), expires_at: new Date(Date.now() + 3600e3).toISOString(), return_url: null, checkout_receiver: null };
    const db = (over) =>
      createFakeSupabase({
        api_transactions: [{ ...row, ...over }],
        api_platforms: [{ id: 'p1', account_id: 'acc-shop', display_name: 'Ada', wallet_address: '0x' + 'ab'.repeat(20), enabled: true, created_by: 'merchant' }],
        accounts: [{ id: 'acc-shop', username: 'ada' }],
      }).client;
    assert.equal((await WC.loadCheckout(db({ source: 'merchant', merchant_fee_bps: 0 }), id)).fixedFeeBps, 0);
    assert.equal((await WC.loadCheckout(db({ source: 'api', merchant_fee_bps: null }), id)).fixedFeeBps, null);
    assert.equal((await BP.loadCheckout(db({ source: 'merchant', merchant_fee_bps: 50 }), id, 'giwa_sepolia')).fixedFeeBps, 50);
    assert.equal((await BP.loadCheckout(db({ source: 'api' }), id, 'giwa_sepolia')).fixedFeeBps, null);
    assert.match(read('web/app/api/checkout/[id]/pay/route.ts'), /checkoutFeeUnits\(\{[^}]*\}, fixedBps: fresh\.fixedFeeBps \}\)/);
    assert.match(read('web/app/api/checkout/[id]/quote/route.ts'), /checkoutFeeUnits\(\{[^}]*\}, fixedBps: view\.fixedFeeBps \}\)/);
    assert.match(read('lib/api/checkoutPay.js'), /checkoutFeeUnits\(\{ provider, asset: view\.asset, amountUnits: due, chainKey: chain\.id, fixedBps: view\.fixedFeeBps \}\)/);
  });
});

describe('a request past its deadline', () => {
  function watcher(rows, now) {
    const fake = createFakeSupabase({ api_transactions: rows });
    const moved = [];
    const w = PW.makePaymentWatcher({
      supabase: {
        from: (t) => fake.client.from(t),
        rpc: async (name, args) => {
          moved.push(args.p_transaction_id);
          return { data: null, error: null };
        },
      },
      provider: {},
      chain: { id: 'giwa_sepolia', chainId: 91342 },
      log: { warn() {}, info() {} },
      now: () => now,
    });
    return { w, moved };
  }

  it('stays open a grace for a payment already under way; an API checkout expires at once', async () => {
    const now = Date.now();
    const at = (ms) => new Date(now - ms).toISOString();
    const rows = [
      { id: 'merchant-just-past', kind: 'payment', state: 'accepted', source: 'merchant', expires_at: at(60e3) },
      { id: 'merchant-long-past', kind: 'payment', state: 'accepted', source: 'merchant', expires_at: at(PW.MERCHANT_EXPIRY_GRACE_MS + 1000) },
      { id: 'api-just-past', kind: 'payment', state: 'accepted', source: 'api', expires_at: at(60e3) },
    ];
    const { w, moved } = watcher(rows, now);
    assert.equal(await w.expire(), 2);
    assert.deepEqual(moved.sort(), ['api-just-past', 'merchant-long-past']);
    assert.equal(PW.MERCHANT_EXPIRY_GRACE_MS, 15 * 60 * 1000);
  });

  it('takes no new payment: the pay route refuses from the deadline itself', () => {
    const route = read('web/app/api/checkout/[id]/pay/route.ts');
    assert.match(route, /fresh\.state !== 'accepted' \|\| Date\.parse\(fresh\.expiresAt\) <= Date\.now\(\)/);
  });
});

describe('the request page', () => {
  const view = read('web/components/MerchantRequestView.tsx');
  const page = read('web/app/pay/o/[token]/page.tsx');

  it('pays in place for a customer, through the request\'s checkout, and never offers the business its own', () => {
    assert.match(page, /viewer=\{!viewer \? 'signed_out' : request && viewer === request\.platformAccountId \? 'owner' : 'customer'\}/);
    assert.match(view, /viewer === 'owner' \? \(\s*<p[^>]*>\{t\('req\.ownRequest'\)\}<\/p>\s*\) : viewer === 'customer' \? \(\s*<>\s*<CheckoutAccountPay\s*id=\{request\.checkoutId\}/);
  });

  it('sends a signed-out visitor to sign up or log in, and straight back', async () => {
    assert.match(view, /href=\{`\/signup\?next=\$\{encodeURIComponent\(`\/pay\/o\/\$\{token\}`\)\}`\}/);
    assert.match(view, /href=\{`\/login\?next=\$\{encodeURIComponent\(`\/pay\/o\/\$\{token\}`\)\}`\}/);
    const { safeNext } = await import('../web/lib/safeNext.ts');
    const back = '/pay/o/' + 'A'.repeat(22);
    assert.equal(safeNext(encodeURIComponent(back)), back);
  });

  it('gives test funds in one tap: tUSD to pay, then ETH for the network', () => {
    assert.match(view, /fetch\('\/api\/faucet\/claim\?asset=tusd', \{ method: 'POST' \}\);\s*await fetch\('\/api\/faucet\/claim', \{ method: 'POST' \}\)\.catch\(\(\) => null\);/);
  });
});

describe('one transaction, one request', () => {
  const sql = read('supabase/migrations/20261212120000_merchant_one_tx.sql');

  it('is held by the database: a request settles once, a transaction settles one request', () => {
    assert.match(sql, /transaction_id uuid primary key references public\.api_transactions \(id\) on delete cascade,/);
    assert.match(sql, /constraint merchant_settlements_tx_hash_key unique \(tx_hash\)/);
    assert.match(sql, /if tx\.state = 'accepted' and total >= tx\.amount::numeric and tx\.source = 'merchant' then\s*-- One transaction settles one merchant request, and a request settles once\.\s*insert into public\.merchant_settlements \(transaction_id, tx_hash\)\s*values \(tx\.id, lower\(p_tx_hash\)\)\s*on conflict do nothing\s*returning transaction_id into claimed;\s*if claimed is null then\s*return 'tx_used';/);
    assert.match(sql, /alter table public\.merchant_settlements enable row level security;/);
  });

  it('keeps everything else api_record_payment did', () => {
    const prev = read('supabase/migrations/20261211140000_merchant_requests.sql');
    const body = (s) => s.slice(s.indexOf('create or replace function public.api_record_payment'), s.indexOf('$$;', s.indexOf('create or replace function public.api_record_payment')));
    const strip = (s) => s.replace(/\n  claimed uuid;/, '').replace(/  if tx\.state = 'accepted' and total >= tx\.amount::numeric and tx\.source = 'merchant' then[\s\S]*?end if;\n  end if;\n\n/, '');
    assert.equal(strip(body(sql)), body(prev));
  });
});

/**
 * Merchant Mode slice 6: the receipt of a paid merchant request
 * (web/lib/merchantReceipt.ts on /pay/o/[token], with components/ReceiptCard.tsx).
 *
 * Pinned: only a paid request has one; it shows what was paid, the business
 * fee (or "No fee") and what the business received, which add up; the time
 * and transaction are the settling payment's; the customer is named as on
 * every receipt (@username only if shown on Scan, masked otherwise) and a payer
 * outside Flizy by no address; the business by its name and @username; the
 * card shows the merchant lines in place of the plain amount, keeps the
 * testnet line, and offers no image without one; the ordinary receipt is
 * unchanged.
 *
 * Run: node --test test/merchantReceipt.test.js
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

let MR;
let RV;
before(async () => {
  MR = await import('../web/lib/merchantReceipt.ts');
  RV = await import('../web/lib/receiptView.ts');
});

const TOKEN = 'A'.repeat(22);
const TX = '0x' + 'f'.repeat(64);
const PAYER = '0x' + 'cd'.repeat(20);

function world({ tx = {}, payer = { username: 'tolu', scan_show_username: true }, payerAddress = PAYER } = {}) {
  return createFakeSupabase({
    api_transactions: [
      {
        id: 'req-1',
        platform_id: 'plat-1',
        kind: 'payment',
        source: 'merchant',
        state: 'confirmed',
        amount: '10000000',
        asset: 'TUSD',
        reference: 'ORD-1024',
        description: 'Two plates',
        public_token: TOKEN,
        merchant_fee_bps: 50,
        received_units: '10000000',
        fee_amount: '50000',
        overpaid: false,
        expires_at: new Date(Date.now() + 3600e3).toISOString(),
        created_at: '2026-12-12T09:00:00.000Z',
        settled_at: '2026-12-12T09:05:00.000Z',
        cancelled_at: null,
        tx_hash: TX,
        ...tx,
      },
    ],
    api_platforms: [{ id: 'plat-1', account_id: 'acc-shop' }],
    api_payment_receipts: [{ transaction_id: 'req-1', tx_hash: TX, payer: payerAddress }],
    accounts: [
      { id: 'acc-shop', username: 'adakitchen', is_business: true, business_name: 'Ada Kitchen', business_category: 'food', deleted_at: null, deactivated_at: null },
      ...(payer ? [{ id: 'acc-tolu', agent_wallet_address: PAYER.toUpperCase().replace('0X', '0x'), ...payer }] : []),
    ],
  }).client;
}

describe('a paid request\'s receipt', () => {
  it('shows what was paid, the fee and what the business received, adding up', async () => {
    const r = await MR.merchantReceipt(world(), TOKEN);
    assert.deepEqual(r.merchant, { business: 'Ada Kitchen', username: 'adakitchen', reference: 'ORD-1024', gross: '10.00', fee: '0.05', net: '9.95' });
    assert.equal(r.amount, '10.00');
    assert.equal(r.unit, 'tUSD');
    assert.equal(r.to, 'Ada Kitchen');
    assert.equal(r.note, 'Two plates');
    assert.equal(r.at, '2026-12-12T09:05:00.000Z', 'the settling payment\'s time');
    assert.equal(r.txHash, TX);
    assert.match(r.explorerUrl, new RegExp(`/tx/${TX}$`));
    assert.equal(r.pagePath, `/pay/o/${TOKEN}`);
    assert.equal(r.imagePath, null);
  });

  it('says no fee when none was kept', async () => {
    const r = await MR.merchantReceipt(world({ tx: { fee_amount: null, merchant_fee_bps: 0 } }), TOKEN);
    assert.equal(r.merchant.fee, null);
    assert.equal(r.merchant.net, '10.00');
  });

  it('names the customer as every receipt does, and an outside payer by no address', async () => {
    assert.equal((await MR.merchantReceipt(world(), TOKEN)).from, '@tolu');
    assert.equal((await MR.merchantReceipt(world({ payer: { username: 'tolu', scan_show_username: false } }), TOKEN)).from, 't***u');
    assert.equal((await MR.merchantReceipt(world({ payer: { username: null } }), TOKEN)).from, RV.ANON_PARTY);
    const outside = await MR.merchantReceipt(world({ payer: null }), TOKEN);
    assert.equal(outside.from, RV.OUTSIDE_PARTY);
    assert.equal(outside.fromKind, 'wallet');
    assert.doesNotMatch(JSON.stringify(outside), /0xcdcd/i, 'no payer address anywhere');
  });

  it('is nothing for a request that is not paid, or not found', async () => {
    for (const state of ['accepted', 'submitted', 'expired', 'cancelled', 'failed']) {
      assert.equal(await MR.merchantReceipt(world({ tx: { state } }), TOKEN), null, state);
    }
    assert.equal(await MR.merchantReceipt(world(), 'B'.repeat(22)), null);
  });
});

describe('the receipt card', () => {
  const card = read('web/components/ReceiptCard.tsx');

  it('shows the merchant lines in place of the plain amount, and keeps the testnet line', () => {
    assert.match(card, /\{p\.merchant \? \(\s*<>\s*<Row name=\{t\('receiptPage\.business'\)\}>/);
    assert.match(card, /<span className="block text-\[#3ddc84\]">\{t\('receiptPage\.verifiedOnChain'\)\}<\/span>/);
    assert.match(card, /\{p\.merchant\.fee \? `\$\{p\.merchant\.fee\} \$\{p\.unit\}` : t\('receiptPage\.noFee'\)\}/);
    assert.match(card, /\{p\.merchant \? null : \(\s*<Row name=\{t\('pay\.amount'\)\}/);
    assert.match(card, /\{t\('receiptPage\.testnet', \{ network: p\.network \}\)\}/);
  });

  it('offers no image without one, and the ordinary receipt keeps its image', () => {
    assert.match(card, /async function imageFile\(\): Promise<File \| null> \{\s*if \(!p\.imagePath\) return null;/);
    assert.match(card, /\{p\.imagePath \? \(\s*<div className="mt-6 grid grid-cols-3 gap-2\.5 sm:gap-3">/);
    assert.match(read('web/app/r/[token]/page.tsx'), /imagePath=\{`\/r\/\$\{params\.token\}\/image`\}/);
  });

  it('is what a paid request\'s page shows', () => {
    assert.match(read('web/app/pay/o/[token]/page.tsx'), /if \(request\?\.status === 'paid'\) \{\s*const receipt = await merchantReceipt\(db, String\(token \|\| ''\)\)\.catch\(\(\) => null\);\s*if \(receipt\) return <ReceiptCard \{\.\.\.receipt\} \/>;/);
  });
});

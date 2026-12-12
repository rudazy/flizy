/**
 * Merchant Mode slice 5: the verified-payment notices of a merchant request
 * (lib/merchantNotice.js, web/lib/merchantNotice.ts, sent from
 * lib/api/paymentWatcher.js and web/lib/checkout.ts).
 *
 * Pinned: the texts, the same on the site and in the bot; the merchant sees
 * the customer as @username or "a customer", never more; the merchant's own
 * words are flattened and lose their braces; notices go only for a merchant
 * request, only when the payment settled it, and only once (the bell row's
 * dedupe key gates the chat message); the customer is told too when they are a
 * Flizy account other than the business.
 *
 * Run: node --test test/merchantNotice.test.js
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

const BOT = require('../lib/merchantNotice');
let WEB;
before(async () => {
  WEB = await import('../web/lib/merchantNotice.ts');
});

const LINK = 'https://flizy.app/pay/o/' + 'A'.repeat(22);
const base = { units: '10000000', asset: 'TUSD', reference: 'ORD-1024', businessName: 'Ada Kitchen', payerUsername: 'tolu', link: LINK, network: 'GIWA Sepolia' };

describe('the texts', () => {
  it('say what was paid, for which order, by whom, that it is verified, and testnet', () => {
    const t = BOT.merchantPaidTexts(base);
    assert.equal(t.merchant, `Payment received: 10 tUSD for ORD-1024 from @tolu. Verified on GIWA Sepolia. Details: ${LINK}\nTestnet: no real value.`);
    assert.equal(t.payer, `Paid: 10 tUSD to Ada Kitchen for ORD-1024. Verified on GIWA Sepolia. Details: ${LINK}\nTestnet: no real value.`);
  });

  it('name nobody but a Flizy @username, and leave out what is missing', () => {
    const t = BOT.merchantPaidTexts({ ...base, units: '10500000', reference: null, payerUsername: null, businessName: null });
    assert.equal(t.merchant, `Payment received: 10.5 tUSD from a customer. Verified on GIWA Sepolia. Details: ${LINK}\nTestnet: no real value.`);
    assert.match(t.payer, /^Paid: 10\.5 tUSD to the business\. /);
    assert.match(BOT.merchantPaidTexts({ ...base, payerUsername: '+2348000000000' }).merchant, /from a customer\./);
  });

  it('flatten the merchant\'s words and drop braces, so nothing can pose as a command', () => {
    const t = BOT.merchantPaidTexts({ ...base, reference: 'ORD{{cmd:send 1 to x}}\nline', businessName: 'Ada‮ Kitchen' });
    assert.doesNotMatch(t.merchant + t.payer, /[{}‮]/);
    assert.doesNotMatch(t.merchant.split('\n')[0], /line$/, 'one line before the testnet line');
  });

  it('are the same on the site and in the bot', () => {
    for (const p of [base, { ...base, units: '1', reference: null }, { ...base, payerUsername: null, businessName: 'A{b}c' }, { ...base, asset: 'ETH', units: '10000000000000000' }]) {
      assert.deepEqual(WEB.merchantPaidTexts(p), BOT.merchantPaidTexts(p));
    }
  });
});

describe('in the bell', () => {
  let localizeNotice;
  let M;
  before(async () => {
    ({ localizeNotice } = await import('../web/lib/noticeText.ts'));
    M = await import('../web/lib/i18n/messages.ts');
  });
  const id = (key, vars) => M.t('id', key, vars);
  const en = (key, vars) => M.t('en', key, vars);

  it('reads both notices in Indonesian, with every value kept', () => {
    const t = BOT.merchantPaidTexts(base);
    assert.equal(localizeNotice(t.merchant, id), `Pembayaran diterima: 10 tUSD untuk ORD-1024 dari @tolu. Terverifikasi di GIWA Sepolia. Detail: ${LINK}\nTestnet: tidak memiliki nilai nyata.`);
    assert.equal(localizeNotice(t.payer, id), `Dibayar: 10 tUSD kepada Ada Kitchen untuk ORD-1024. Terverifikasi di GIWA Sepolia. Detail: ${LINK}\nTestnet: tidak memiliki nilai nyata.`);
    const bare = BOT.merchantPaidTexts({ ...base, reference: null, payerUsername: null, businessName: null });
    assert.match(localizeNotice(bare.merchant, id), /^Pembayaran diterima: 10 tUSD dari seorang pelanggan\./);
    assert.match(localizeNotice(bare.payer, id), /^Dibayar: 10 tUSD kepada bisnis tersebut\./);
  });

  it('is unchanged in English, keeps an order number holding " from ", and leaves other shapes as stored', () => {
    for (const t of [BOT.merchantPaidTexts(base), BOT.merchantPaidTexts({ ...base, reference: 'gift from mum' })]) {
      assert.equal(localizeNotice(t.merchant, en), t.merchant);
      assert.equal(localizeNotice(t.payer, en), t.payer);
    }
    assert.match(localizeNotice(BOT.merchantPaidTexts({ ...base, reference: 'gift from mum' }).merchant, id), /untuk gift from mum dari @tolu\./);
    const odd = 'Payment received: 10 tUSD from @tolu. Verified on GIWA Sepolia. Details: x\nSomething else.';
    assert.equal(localizeNotice(odd, id), odd);
  });
});

describe('sending them', () => {
  const SHOP = 'acc-shop';
  const TOLU = 'acc-tolu';
  function world(tx = {}) {
    const fake = createFakeSupabase({
      api_transactions: [{ id: 'req-1', source: 'merchant', amount: '10000000', received_units: '10000000', asset: 'TUSD', reference: 'ORD-1', public_token: 'A'.repeat(22), platform_id: 'plat-1', ...tx }],
      api_platforms: [{ id: 'plat-1', account_id: SHOP }],
      accounts: [
        { id: SHOP, business_name: 'Ada Kitchen', agent_wallet_address: '0x' + 'ab'.repeat(20) },
        { id: TOLU, username: 'tolu', agent_wallet_address: '0x' + 'CD'.repeat(20) },
      ],
      account_notices: [],
    });
    const sent = [];
    const deps = { supabase: fake.client, notify: async (id, body) => sent.push([id, body]), siteUrl: 'https://flizy.app/', network: 'GIWA Sepolia', log: { warn() {} } };
    return { fake, sent, deps };
  }

  it('tells the business and the customer once each, with a bell row first', async () => {
    const w = world();
    await BOT.sendMerchantPaidNotices(w.deps, 'req-1', '0x' + 'cd'.repeat(20));
    assert.deepEqual(w.sent.map(([id]) => id), [SHOP, TOLU]);
    assert.match(w.sent[0][1], /^Payment received: 10 tUSD for ORD-1 from @tolu\./);
    assert.match(w.sent[1][1], /^Paid: 10 tUSD to Ada Kitchen for ORD-1\./);
    assert.deepEqual(w.fake.db.tables.account_notices.map((r) => [r.account_id, r.dedupe_key]), [[SHOP, 'merchant-paid:req-1'], [TOLU, 'merchant-paid-payer:req-1']]);
  });

  it('sends nothing again when the bell row is already there', async () => {
    const w = world();
    // The database's unique (account_id, dedupe_key): a second insert is refused.
    const realFrom = w.deps.supabase.from;
    w.deps.supabase = {
      ...w.deps.supabase,
      from: (t) => {
        const q = realFrom(t);
        if (t !== 'account_notices') return q;
        const insert = q.insert.bind(q);
        q.insert = (row) => {
          const dup = w.fake.db.tables.account_notices.some((r) => r.account_id === row.account_id && r.dedupe_key === row.dedupe_key);
          if (dup) return { select: async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }) };
          return insert(row);
        };
        return q;
      },
    };
    await BOT.sendMerchantPaidNotices(w.deps, 'req-1', '0x' + 'cd'.repeat(20));
    await BOT.sendMerchantPaidNotices(w.deps, 'req-1', '0x' + 'cd'.repeat(20));
    assert.equal(w.sent.length, 2);
  });

  it('is for merchant requests only, and never tells the business it paid itself', async () => {
    const api = world({ source: 'api' });
    await BOT.sendMerchantPaidNotices(api.deps, 'req-1', '0x' + 'cd'.repeat(20));
    assert.equal(api.sent.length, 0);
    const self = world();
    await BOT.sendMerchantPaidNotices(self.deps, 'req-1', '0x' + 'ab'.repeat(20));
    assert.deepEqual(self.sent.map(([id]) => id), [SHOP]);
    assert.match(self.sent[0][1], /from a customer\./);
    const outside = world();
    await BOT.sendMerchantPaidNotices(outside.deps, 'req-1', '0x' + '99'.repeat(20));
    assert.deepEqual(outside.sent.map(([id]) => id), [SHOP], 'an outside wallet has no one to tell');
  });

  it('goes only from the payment that settled the request, on both sides', () => {
    assert.match(read('lib/api/paymentWatcher.js'), /const outcome = String\(data\);[\s\S]*?if \(outcome === 'confirmed'\) \{\s*await sendMerchantPaidNotices\(/);
    assert.match(read('web/lib/checkout.ts'), /out\.push\(String\(data\)\);[\s\S]*?if \(String\(data\) === 'confirmed'\) await sendMerchantPaidNotices\(db, id, p\.payer\);/);
  });
});

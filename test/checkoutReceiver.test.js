/**
 * Flizy Pay API checkouts through FlizyCheckoutReceiver: the signed quote, the
 * fee out of what the platform receives, and a checkout counting only its own
 * receiver.
 *
 * Covers: the site's and the VPS's constants equal the deployment record; both
 * signers produce the signature the contract accepts
 * (contracts/test/FlizyCheckoutReceiver.t.sol FlizyCheckoutReceiverServerVectorTest);
 * a signing key that is unset, malformed or not the trusted one; the fee is the
 * merchant fee, capped at a tenth, and 0 with fees off; quotes refuse a fee
 * over the cap; the receipt reader takes only this checkout's CheckoutPaid
 * events from this receiver; a checkout made for the fee-taking receiver is
 * never credited by the old one, nor an old checkout by the new one, on the
 * site and in the watcher; the watcher records the fee; the ledger sweep
 * writes each fee once, priced, and leaves one it cannot price for later;
 * rewards give nothing for a checkout fee; the routes, the create, the API view
 * and the migration hold their rules.
 *
 * Run: node --test test/checkoutReceiver.test.js
 */

const { describe, it, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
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

const deployment = require('../deployments/giwa-sepolia.json');
const CQ = require('../lib/api/checkoutQuote');
const PW = require('../lib/api/paymentWatcher');
const rewards = require('../lib/rewards');
const { resolveListedSendAsset } = require('../lib/dex');

let WQ;
let WR;
let WC;
let AP;
before(async () => {
  WQ = await import('../web/lib/checkoutQuote.ts');
  WR = await import('../web/lib/checkoutReceiver.ts');
  WC = await import('../web/lib/checkout.ts');
  AP = await import('../web/lib/apiPayments.ts');
});

/** A test key and the signature both signers give for one quote: contracts/test/FlizyCheckoutReceiver.t.sol checks it on chain code. */
const VECTOR = {
  key: '0x298ac077611d95f3aff6120263f0c11c0ec9959915708eeccbbd1190da2c13d7',
  signer: '0x67Fa305D30b73c4b44e4808dBF24192BC0D0691D',
  args: { invoiceId: '0x' + 'ab'.repeat(32), payee: '0x' + '11'.repeat(20), token: null, amount: 10n ** 18n, fee: 5n * 10n ** 15n, now: 1_800_000_000_000 },
  signature:
    '0x82666361708723c3edb5221e741c793d0eb2e04d8f2e39308fc9bfb4b11cf32f5cf42b55d6e445ea4f6114ffd087b736334eb18e6b241435466c41aec0d5366f1b',
};
const EVENT = new ethers.Interface([
  'event CheckoutPaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee)',
  'event PaymentReceived(bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount)',
]);
const INVOICE = '0x' + '5a'.repeat(32);
const WALLET = ethers.getAddress('0x' + 'aa'.repeat(20));
const PAYER = ethers.getAddress('0x' + 'bb'.repeat(20));
const OLD_RECEIVER = ethers.getAddress(deployment.paymentReceiver.address);

function paidLog({ address = CQ.CHECKOUT_RECEIVER, invoiceId = INVOICE, payee = WALLET, token = ethers.ZeroAddress, amount = 10n ** 16n, fee = 5n * 10n ** 13n, index = 0, block = 9_500 } = {}) {
  const { topics, data } = EVENT.encodeEventLog('CheckoutPaid', [invoiceId, PAYER, payee, token, amount, fee]);
  return { address, topics, data, index, blockNumber: block, transactionHash: '0x' + 'cd'.repeat(32) };
}
function oldLog({ invoiceId = INVOICE, payee = WALLET, amount = 10n ** 16n, index = 0, block = 9_500 } = {}) {
  const { topics, data } = EVENT.encodeEventLog('PaymentReceived', [invoiceId, PAYER, payee, ethers.ZeroAddress, amount]);
  return { address: OLD_RECEIVER, topics, data, index, blockNumber: block, transactionHash: '0x' + 'ce'.repeat(32) };
}

describe('the receiver the site and the VPS pay', () => {
  it('is the deployed one, with the signer and fee cap the contract fixed', () => {
    const d = deployment.checkoutReceiver;
    assert.equal(WR.CHECKOUT_RECEIVER, d.address);
    assert.equal(WR.CHECKOUT_QUOTE_SIGNER, d.quoteSigner);
    assert.equal(CQ.CHECKOUT_RECEIVER, ethers.getAddress(d.address));
    assert.equal(CQ.CHECKOUT_QUOTE_SIGNER, ethers.getAddress(d.quoteSigner));
    assert.deepEqual(d.constructorArgs, [d.quoteSigner, d.treasury]);
    assert.equal(d.treasury, deployment.treasury, 'checkout fees go to the same treasury as the other fees');
    assert.equal(WQ.MAX_FEE_DIVISOR, BigInt(d.maxFeeDivisor));
    assert.deepEqual({ ...WQ.QUOTE_DOMAIN }, { ...CQ.QUOTE_DOMAIN });
    assert.equal(WQ.CHECKOUT_PAID_TOPIC, CQ.CHECKOUT_PAID_TOPIC);
  });

  it('calls and an event shaped exactly as the contract declares them', () => {
    const sol = read('contracts/src/pay/FlizyCheckoutReceiver.sol');
    assert.match(sol, /event CheckoutPaid\(\s*bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee\s*\);/);
    assert.match(sol, /"Quote\(bytes32 invoiceId,address payee,address token,uint256 amount,uint256 fee,uint256 deadline\)"/);
    assert.match(sol, /uint256 public constant MAX_FEE_DIVISOR = 10;/);
    assert.match(sol, /EIP712\("FlizyCheckoutReceiver", "1"\)/);
    const site = new ethers.Interface(WR.CHECKOUT_RECEIVER_ABI);
    for (const fn of ['payNative', 'payToken']) {
      assert.equal(site.getFunction(fn).format(), `${fn}((bytes32,address,address,uint256,uint256,uint256),bytes)`);
    }
    assert.equal(CQ.CHECKOUT_PAID_TOPIC, ethers.id('CheckoutPaid(bytes32,address,address,address,uint256,uint256)'));
  });
});

describe('quotes', () => {
  it('both signers give the signature the contract accepts', async () => {
    const signer = new ethers.Wallet(VECTOR.key);
    assert.equal(signer.address, VECTOR.signer);
    const web = await WQ.signCheckoutQuote({ signer, ...VECTOR.args });
    const vps = await CQ.signCheckoutQuote({ signer, ...VECTOR.args });
    assert.equal(web.signature, VECTOR.signature);
    assert.deepEqual(vps, web);
    assert.equal(web.quote.deadline, String(1_800_000_000 + WQ.QUOTE_TTL_SECONDS));
    assert.equal(ethers.verifyTypedData(WQ.QUOTE_DOMAIN, WQ.QUOTE_TYPES, web.quote, web.signature), VECTOR.signer);
    assert.match(read('contracts/test/FlizyCheckoutReceiver.t.sol'), new RegExp(`hex"${VECTOR.signature.slice(2)}"`));
  });

  it('refuse a fee over a tenth, no amount, and an invoice id that is not 32 bytes', async () => {
    const signer = new ethers.Wallet(VECTOR.key);
    for (const S of [WQ, CQ]) {
      await assert.rejects(S.signCheckoutQuote({ signer, ...VECTOR.args, fee: 10n ** 17n + 1n }), /over the cap/);
      await assert.rejects(S.signCheckoutQuote({ signer, ...VECTOR.args, amount: 0n, fee: 0n }), /positive/);
      await assert.rejects(S.signCheckoutQuote({ signer, ...VECTOR.args, invoiceId: '0x1234' }), /32 bytes/);
    }
  });

  it('the signing key: unset is none, anything but the trusted key throws', () => {
    for (const S of [WQ, CQ]) {
      assert.equal(S.quoteSigner({}), null);
      assert.throws(() => S.quoteSigner({ CHECKOUT_QUOTE_SIGNER_KEY: 'nope' }), /not a private key/);
      assert.throws(() => S.quoteSigner({ CHECKOUT_QUOTE_SIGNER_KEY: VECTOR.key }), /not the key FlizyCheckoutReceiver trusts/);
    }
    assert.equal(WQ.receiverForNewCheckout({}), null, 'unset: new checkouts stay on the old receiver');
    assert.throws(() => WQ.receiverForNewCheckout({ CHECKOUT_QUOTE_SIGNER_KEY: VECTOR.key }), /trusts/);
  });

  it('the fee: the merchant fee, at most a tenth of the amount, and 0 with fees off', async () => {
    for (const S of [WQ, CQ]) {
      assert.equal(S.capFee(100n, 1000n), 100n);
      assert.equal(S.capFee(101n, 1000n), 100n);
      assert.equal(S.capFee(5n, 9n), 0n);
    }
    const ON = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: deployment.treasury };
    const pool = { flz: ethers.ZeroAddress, pair: ethers.ZeroAddress };
    // tUSD is priced at $1: 0.5% of 100 tUSD, and $0.01 at least.
    assert.equal(await CQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 100_000_000n, chainKey: 'giwa_sepolia', env: ON }), 500_000n);
    assert.equal(await WQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 100_000_000n, flzPool: pool, env: ON }), 500_000n);
    assert.equal(await CQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 1_000_000n, chainKey: 'giwa_sepolia', env: ON }), 10_000n, 'the $0.01 least');
    // 0.05 tUSD: the $0.01 least is a fifth of it, so the cap holds it to a tenth.
    assert.equal(await CQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 50_000n, chainKey: 'giwa_sepolia', env: ON }), 5_000n);
    assert.equal(await WQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 50_000n, flzPool: pool, env: ON }), 5_000n);
    assert.equal(await CQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 100_000_000n, chainKey: 'giwa_sepolia', env: {} }), 0n);
    assert.equal(await WQ.checkoutFeeUnits({ provider: {}, asset: 'TUSD', amountUnits: 100_000_000n, flzPool: pool, env: {} }), 0n);
  });
});

describe('what a receipt pays', () => {
  const view = { payee: WALLET, invoiceId: INVOICE, asset: 'ETH' };
  const receipt = (logs, status = 1) => ({ status, logs });

  it('only this checkout\'s CheckoutPaid events, from FlizyCheckoutReceiver, with their fee', () => {
    const got = WQ.checkoutPaidIn(receipt([paidLog()]), view);
    assert.equal(got.length, 1);
    assert.deepEqual([got[0].units, got[0].feeUnits, got[0].payer, got[0].asset], [10n ** 16n, 5n * 10n ** 13n, PAYER.toLowerCase(), 'ETH']);
    const ignored = [
      paidLog({ address: ethers.getAddress('0x' + '99'.repeat(20)) }),
      paidLog({ invoiceId: '0x' + '33'.repeat(32) }),
      paidLog({ payee: ethers.getAddress('0x' + 'ee'.repeat(20)) }),
      paidLog({ token: resolveListedSendAsset('TUSD', 'giwa_sepolia').tokenAddress }),
      oldLog(),
    ];
    assert.deepEqual(WQ.checkoutPaidIn(receipt(ignored), view), []);
    assert.deepEqual(WQ.checkoutPaidIn(receipt([paidLog()], 0), view), [], 'a failed transaction paid nothing');
  });

  it('a checkout counts only its own receiver: the new one never through the old, the old one never through the new', () => {
    const both = receipt([paidLog({ index: 0 }), oldLog({ index: 1 })]);
    const fresh = WC.checkoutPaymentsIn(both, { ...view, receiver: WR.CHECKOUT_RECEIVER.toLowerCase() });
    assert.deepEqual(fresh.map((p) => [p.logIndex, p.feeUnits]), [[0, 5n * 10n ** 13n]]);
    const older = WC.checkoutPaymentsIn(both, { ...view, receiver: null });
    assert.deepEqual(older.map((p) => [p.logIndex, p.feeUnits ?? 0n]), [[1, 0n]]);
    assert.deepEqual(WC.checkoutPaymentsIn(both, { ...view, receiver: '0x' + '99'.repeat(20) }), [], 'a receiver the site does not know pays nothing');
  });
});

describe('the watcher', () => {
  let fake;
  let calls;
  let logs;
  const chain = { id: 'giwa_sepolia', chainId: 91342 };
  const provider = {
    getBlockNumber: async () => 10_001,
    getLogs: async (f) => logs.filter((l) => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock),
  };
  function setup(receiver) {
    calls = { record: [] };
    fake = createFakeSupabase({
      api_payment_cursor: [{ id: true, last_block: 9_000 }],
      api_transactions: [{ id: 'pay-1', kind: 'payment', platform_id: 'plat-1', asset: 'ETH', invoice_id: INVOICE, state: 'accepted', checkout_receiver: receiver, expires_at: new Date(Date.now() + 3600e3).toISOString() }],
      api_platforms: [{ id: 'plat-1', account_id: 'acc-1', wallet_address: WALLET }],
      accounts: [{ id: 'acc-1', agent_wallet_address: WALLET.toLowerCase(), accept_outside_pay: false }],
      external_payments: [],
    });
  }
  const watcher = () =>
    PW.makePaymentWatcher({
      supabase: {
        from: (t) => fake.client.from(t),
        async rpc(name, args) {
          if (name === 'api_record_payment') {
            calls.record.push(args);
            return { data: 'confirmed', error: null };
          }
          return fake.client.rpc(name, args);
        },
      },
      provider,
      chain,
      log: { warn() {}, info() {} },
      notify: async () => {},
    });

  it('a checkout made for FlizyCheckoutReceiver: its CheckoutPaid is recorded with the fee', async () => {
    setup(CQ.CHECKOUT_RECEIVER.toLowerCase());
    logs = [paidLog()];
    await watcher().scanOnce();
    assert.equal(calls.record.length, 1);
    assert.deepEqual([calls.record[0].p_units, calls.record[0].p_fee_units], [String(10n ** 16n), String(5n * 10n ** 13n)]);
  });

  it('the same checkout paid through FlizyPaymentReceiver: never credited to it', async () => {
    setup(CQ.CHECKOUT_RECEIVER.toLowerCase());
    logs = [oldLog()];
    await watcher().scanOnce();
    assert.equal(calls.record.length, 0);
  });

  it('a checkout from before it: the old log counts, with no fee, and a CheckoutPaid for it does not', async () => {
    setup(null);
    logs = [oldLog({ block: 9_500 }), paidLog({ block: 9_600 })];
    await watcher().scanOnce();
    assert.equal(calls.record.length, 1);
    assert.equal(calls.record[0].p_fee_units, '0');
    assert.equal(calls.record[0].p_tx_hash, '0x' + 'ce'.repeat(32));
  });
});

describe('the fee ledger', () => {
  function setup(asset = 'TUSD') {
    return createFakeSupabase({
      api_payment_receipts: [
        { id: 'rc-1', transaction_id: 'pay-1', tx_hash: '0x' + 'cd'.repeat(32), fee_units: '250000', fee_recorded_at: null, created_at: '2026-12-02T10:00:00Z' },
        { id: 'rc-2', transaction_id: 'pay-1', tx_hash: '0x' + 'ce'.repeat(32), fee_units: '0', fee_recorded_at: null, created_at: '2026-12-02T10:01:00Z' },
      ],
      api_transactions: [{ id: 'pay-1', kind: 'payment', asset, platform_id: 'plat-1' }],
      api_platforms: [{ id: 'plat-1', account_id: 'acc-1' }],
      fee_ledger: [],
    });
  }

  it('writes each recorded fee once, priced, as an api_checkout fee on its receipt, and marks it done', async () => {
    const fake = setup();
    const quiet = { warn() {} };
    assert.equal(await CQ.recordCheckoutFees({ supabase: fake.client, provider: {}, chainKey: 'giwa_sepolia', env: {}, log: quiet }), 1);
    const row = fake.db.tables.fee_ledger[0];
    assert.deepEqual(
      [row.source_kind, row.source_id, row.kind, row.asset, row.fee_units, row.fee_usd_micro, row.account_id, row.state],
      ['checkout', 'rc-1', 'api_checkout', 'TUSD', '250000', '250000', 'acc-1', 'charged']
    );
    assert.ok(fake.db.tables.api_payment_receipts[0].fee_recorded_at);
    assert.equal(fake.db.tables.api_payment_receipts[1].fee_recorded_at, null, 'no fee, nothing to write');
    assert.equal(await CQ.recordCheckoutFees({ supabase: fake.client, provider: {}, chainKey: 'giwa_sepolia', env: {}, log: quiet }), 0);
    assert.equal(fake.db.tables.fee_ledger.length, 1);
  });

  it('a fee it cannot price waits for the next run', async () => {
    const fake = setup('FLZ');
    const warned = [];
    const provider = { call: async () => { throw new Error('rpc down'); } };
    assert.equal(await CQ.recordCheckoutFees({ supabase: fake.client, provider, chainKey: 'giwa_sepolia', env: {}, log: { warn: (m) => warned.push(m) } }), 0);
    assert.equal(fake.db.tables.fee_ledger.length, 0);
    assert.equal(fake.db.tables.api_payment_receipts[0].fee_recorded_at, null);
    assert.match(warned[0], /checkout fee rc-1 waits/);
  });

  it('runs with every watcher pass, and earns no rewards', () => {
    assert.match(read('lib/api/paymentWatcher.js'), /await recordCheckoutFees\(\{ supabase, provider, chainKey: chain\.id, env, log \}\);/);
    const cfg = { cashbackBps: 1000, referralBps: 1000, merchantBps: 1000 };
    assert.deepEqual(rewards.planFeeRewards({ kind: 'api_checkout', account_id: 'acc-1', fee_usd_micro: '1000000', net_usd_micro: null }, { business: 'acc-1', inviter: 'inv-1' }, cfg), []);
  });
});

describe('the routes, the API and the migration', () => {
  it('the quote route: same origin, capped, for what is due on an open checkout made for the receiver', () => {
    const src = read('web/app/api/checkout/[id]/quote/route.ts');
    assert.match(src, /const denied = rejectIfCrossOrigin\(req\);/);
    assert.match(src, /takeExternalAttempt\(db, clientIpKey\(req\.headers\)\)/);
    assert.match(src, /if \(view\.receiver !== CHECKOUT_RECEIVER\.toLowerCase\(\)\) return/);
    assert.match(src, /const due = view\.amountUnits - view\.receivedUnits;\s*if \(due <= 0n\) return/);
    assert.match(src, /signCheckoutQuote\(\{ signer, invoiceId: view\.invoiceId, payee: view\.payee, token: view\.token, amount: due, fee \}\)/);
    assert.doesNotMatch(src, /req\.json\(\)|body\./, 'nothing about the quote comes from the browser');
  });

  it('a new checkout records the receiver, and a wrong key refuses the create before anything is written', () => {
    const src = read('web/app/api/v1/payments/route.ts');
    assert.match(src, /checkout_receiver: receiver,/);
    const at = (s) => src.indexOf(s);
    assert.ok(at('receiver = receiverForNewCheckout();') > 0 && at('receiver = receiverForNewCheckout();') < at('const idem = await beginIdempotent('));
  });

  it('the Developers page says what each checkout payment costs', async () => {
    const PT = await import('../web/lib/payoutFeeText.ts');
    const ON = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: deployment.treasury };
    assert.equal(PT.checkoutFeeText(ON), '0.5% of each payment, at least $0.01, out of what you receive');
    assert.equal(PT.checkoutFeeText({ ...ON, FEE_MERCHANT_BPS: '0', FEE_MERCHANT_MIN_USD: '0' }), 'None');
    assert.equal(PT.checkoutFeeText({}), 'None while Flizy fees are off');
    assert.match(read('web/app/api/developers/route.ts'), /checkoutFee: checkoutFeeText\(\),/);
    assert.match(read('web/components/AccountDevelopers.tsx'), /<Row name="Checkout fee" value=\{platform\.checkoutFee\} \/>/);
  });

  it('the payment view shows the fee and what reached the platform', () => {
    const base = { id: 'x', state: 'confirmed', amount: '25000000', asset: 'TUSD', reference: null, metadata: null, received_units: '25000000', overpaid: false, expires_at: 'a', return_url: null, tx_hash: null, settled_at: null, created_at: 'a', updated_at: 'a' };
    const v = AP.paymentView({ ...base, fee_amount: '125000' }, 'https://flizy.app');
    assert.deepEqual([v.received, v.fee, v.net_received], ['25', { amount: '0.125', asset: 'tUSD' }, '24.875']);
    const none = AP.paymentView(base, 'https://flizy.app');
    assert.deepEqual([none.fee, none.net_received], [null, '25']);
    assert.match(AP.PAYMENT_COLUMNS, /\bfee_amount\b/);
  });

  it('the migration: the fee on each receipt, never above what was paid, old callers still work, old rule names gone', () => {
    const sql = read('supabase/migrations/20261203120000_api_checkout_receiver.sql');
    assert.match(sql, /p_fee_units numeric default 0\n\)/);
    assert.match(sql, /check \(fee_units >= 0 and fee_units <= units\)/);
    assert.match(sql, /if fee < 0 or fee > p_units then/);
    assert.match(sql, /drop function if exists public\.api_record_payment\(uuid, text, integer, text, numeric, uuid, text, text, text, text\);/);
    assert.match(sql, /grant execute on function public\.api_record_payment\(uuid, text, integer, text, numeric, uuid, text, text, text, text, numeric\) to service_role;/);
    assert.match(sql, /check \(checkout_receiver is null or \(kind = 'payment' and checkout_receiver ~ '\^0x\[0-9a-f\]\{40\}\$'\)\)/);
    assert.match(sql, /add constraint fee_ledger_kind_check_v2 check \(kind in \('p2p', 'merchant', 'swap', 'api_payout', 'api_checkout', 'adjustment'\)\)/);
    assert.match(sql, /add constraint fee_ledger_source_kind_check_v2 check \(source_kind in \('transfer', 'claim', 'checkout'\)\)/);
  });
});

/**
 * The fee on Flizy Pay API payouts (Phase 0f, part 1): lib/api/payoutFee.js,
 * the allowance sender, the payout worker, the Developers page text and the
 * platform script.
 *
 * Covers: none with fees off or a platform set to none; the person-to-person
 * tiers by default and for an unknown mode, recorded as an api_payout fee; a
 * platform's bps, rounded up; never taken from the payout; settings or a
 * quote that cannot be read wait rather than send; the allowance counts the
 * payout and the fee together and redeems both at once; the worker puts the
 * fee on the plan (so every check counts it), on the payout record, and on
 * both payout kinds, holds the daily limit to the total, and clears it when
 * nothing went out, including a revert the reconciler finds; the page and the
 * script say and set the mode; and (part 2) each payout's API view and its
 * confirmed and claim_pending webhooks show the fee, as the guides say.
 * Who pays it (fee_payer): the recipient by default, out of the amount, so the
 * plan, the hold and the person's notice carry the amount less the fee while
 * every limit holds the amount; or the platform, on top; a fee the amount
 * cannot carry fails; the view and webhooks show gross and net.
 *
 * Run: node --test test/payoutFee.test.js
 */

const { describe, it, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');
const { VECTOR_SECRET } = require('./helpers/derivationVector');

process.env.WALLET_DERIVATION_SECRET = VECTOR_SECRET;
let fake = createFakeSupabase();
mockSupabaseModule({ from: (t) => fake.client.from(t), rpc: (n, a) => fake.client.rpc(n, a) });

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const engine = require('../lib/engine');
const redeem = require('../lib/custody/redeem');
const reserves = require('../lib/reserves');
const agentWallet = require('../lib/agentWallet');
const gatorExecute = require('../lib/gatorExecute');
const accountTxLock = require('../lib/accountTxLock');
const dailyLimits = require('../lib/dailyLimits');
const payCode = require('../lib/payCode');

const PLATFORM = 'plat-1';
const ACCOUNT = 'acct-platform';
const WALLET = '0x' + 'ab'.repeat(20);
const ALICE_WALLET = '0x' + 'a1'.repeat(20);
const HASH = '0x' + 'cd'.repeat(32);
const TREASURY = ethers.getAddress('0x' + '7e'.repeat(20));
const ON = { FEES_ENABLED: 'true', FEE_TREASURY_ADDRESS: TREASURY };

const seen = { executor: [], claims: [], daily: [], plans: [] };
engine.evaluateSendPolicy = async () => ({ decision: 'ALLOW', checks: {} });
engine.evaluateClaimHoldPolicy = async () => ({ decision: 'ALLOW', checks: {} });
engine.buildSendPlan = (args) => ({ intent: 'SEND', input: { amount: args.intent.amountEth, asset: 'ETH' }, route: { kind: 'native_transfer', toAddress: args.intent.toAddress }, actor: args.intent.actor });
engine.buildClaimPlan = (args) => ({ intent: 'CLAIM_HOLD', input: { amount: args.intent.amountEth, asset: 'ETH' }, route: { kind: 'claim_hold' }, actor: args.intent.actor });
engine.assertPlanFunded = (plan) => {
  seen.plans.push(plan);
  return { ok: true };
};
let executorImpl;
engine.executeNativeSend = async (args) => {
  seen.executor.push(args);
  return executorImpl(args);
};
engine.executeClaimHold = async (args) => {
  seen.claims.push(args);
  // As the real hold does: through the allowance, whose hash moves the payout to submitted.
  await args.permission.send({ supabase: fake.client, provider, accountId: ACCOUNT, wallet: WALLET, symbol: 'ETH', amount: 1n, to: ALICE_WALLET, onBroadcast: async () => {} });
  return { ok: true, claim: { id: 'cl-1' }, claimUrl: 'https://flizy.app/claim/x', holdTxHash: HASH };
};
reserves.refusePlanSpend = async () => ({ ok: true });
agentWallet.ensureAgentWallet = async () => ({ agent_wallet_address: WALLET });
gatorExecute.planGasBufferEth = async () => '0.001';
accountTxLock.tryAccountTxLock = async () => ({ ok: true });
accountTxLock.releaseAccountTxLock = async () => {};
dailyLimits.checkDailySendLimitNow = async (id, amount) => {
  seen.daily.push(amount);
  return { ok: true };
};
payCode.resolveFlizyPayDestination = async (db, raw) => (raw === 'alice' ? { found: true, address: ALICE_WALLET, label: '@alice' } : { found: false });
const permissionCalls = { plan: [], send: [] };
redeem.planPermissionSend = async (args) => {
  permissionCalls.plan.push(args);
  return { route: 'permission', signed: {}, available: 10n ** 18n };
};
redeem.sendWithPermission = async (args) => {
  permissionCalls.send.push(args);
  await args.onBroadcast(HASH);
  return { txHash: HASH, receipt: { status: 1 } };
};

// The claim a payout made, as lib/claims.js returns it; set per test.
const claimsMod = require('../lib/claims');
let claimRow = null;
claimsMod.getClaimById = async () => claimRow;

const W = require('../lib/api/payoutWorker');
const AS = require('../lib/api/allowanceSend');
const PF = require('../lib/api/payoutFee');
const fees = require('../lib/fees');
let PT;
let AP;
before(async () => {
  PT = await import('../web/lib/payoutFeeText.ts');
  AP = await import('../web/lib/apiPayouts.ts');
});

const quiet = { warn() {}, info() {}, error() {} };
const provider = {
  getBalance: async () => 10n ** 18n,
  getFeeData: async () => ({ maxFeePerGas: 10n ** 7n, gasPrice: 10n ** 7n }),
};
const chain = { id: 'giwa_sepolia', chainId: 91342, name: 'GIWA Sepolia', nativeSymbol: 'ETH' };
const env = { API_PAYOUTS_ENABLED: 'true', API_RELAYER_KEY: ethers.Wallet.createRandom().privateKey, ...ON };
const ETH_FEE = 6_666_666_666_667n;

describe('the payout fee', () => {
  const ask = (platform, over = {}) =>
    PF.payoutFee({ platform, asset: 'ETH', amountUnits: 10n ** 16n, supabase: createFakeSupabase({ fee_ledger: [] }).client, provider, chainKey: 'giwa_sepolia', env: ON, log: quiet, ...over });

  it('none with fees off, or for a platform set to none', async () => {
    assert.deepEqual(await ask({ payout_fee_mode: 'tier' }, { env: {} }), { ok: true, fee: null });
    assert.deepEqual(await ask({ payout_fee_mode: 'none' }), { ok: true, fee: null });
  });

  it('the person-to-person tiers by default, or for a mode it does not know, as an api_payout fee on top', async () => {
    for (const platform of [{ payout_fee_mode: 'tier' }, {}, { payout_fee_mode: 'other' }]) {
      const out = await ask(platform);
      assert.deepEqual([out.fee.kind, out.fee.feeUnits, out.fee.feeText, out.fee.feeFromAmount], ['api_payout', String(ETH_FEE), '$0.02', false]);
      assert.deepEqual([out.fee.sendUnits, out.fee.totalUnits, out.fee.treasury], [String(10n ** 16n), String(10n ** 16n + ETH_FEE), TREASURY]);
    }
  });

  it("a platform's bps of each payout, rounded up; none when it rounds to 0", async () => {
    const out = await ask({ payout_fee_mode: 'bps', fee_bps: 50 }, { asset: 'TUSD', amountUnits: 100_000_000n });
    assert.deepEqual([out.fee.kind, out.fee.feeUnits, out.fee.tierMicro, out.fee.totalHuman], ['api_payout', '500000', null, '100.5']);
    assert.equal((await ask({ payout_fee_mode: 'bps', fee_bps: 1 }, { asset: 'TUSD', amountUnits: 101n })).fee.feeUnits, '1');
    assert.deepEqual(await ask({ payout_fee_mode: 'bps', fee_bps: 1 }, { asset: 'TUSD', amountUnits: 0n }), { ok: true, fee: null });
  });

  it('paid by the recipient: out of the amount, so the total is the amount and the person gets the rest', async () => {
    const out = await ask({ payout_fee_mode: 'bps', fee_bps: 50 }, { asset: 'TUSD', amountUnits: 100_000_000n, payer: 'recipient' });
    assert.deepEqual(
      [out.fee.feeUnits, out.fee.sendUnits, out.fee.totalUnits, out.fee.sendHuman, out.fee.totalHuman, out.fee.requestedHuman, out.fee.feeFromAmount],
      ['500000', '99500000', '100000000', '99.5', '100.0', '100.0', true]
    );
  });

  it('paid by the recipient, a fee the amount cannot carry: refused for good, not retried', async () => {
    const tier = await ask({ payout_fee_mode: 'tier' });
    const fee = BigInt(tier.fee.feeUnits);
    assert.deepEqual(await ask({ payout_fee_mode: 'tier' }, { amountUnits: fee, payer: 'recipient' }), { ok: false, code: 'amount_below_fee' });
    assert.equal((await ask({ payout_fee_mode: 'tier' }, { amountUnits: fee + 1n, payer: 'recipient' })).fee.sendUnits, '1');
    // Paid by the platform, the same amount is fine: the fee goes on top.
    assert.equal((await ask({ payout_fee_mode: 'tier' }, { amountUnits: fee, payer: 'platform' })).fee.sendUnits, String(fee));
  });

  it('a payer it does not know, or none: charged to the platform, the older rule', async () => {
    for (const payer of [undefined, null, 'other']) {
      const out = await ask({ payout_fee_mode: 'tier' }, { payer });
      assert.deepEqual([out.fee.sendUnits, out.fee.feeFromAmount], [String(10n ** 16n), false], String(payer));
    }
    assert.deepEqual(PF.FEE_PAYERS, ['recipient', 'platform']);
  });

  it('settings or a quote that cannot be read: not worked out, so the payout waits', async () => {
    assert.deepEqual(await ask({ payout_fee_mode: 'tier' }, { env: { FEES_ENABLED: 'true' } }), { ok: false, reason: 'fee settings unreadable' });
    const noFeeData = { getFeeData: async () => { throw new Error('rpc down'); } };
    assert.deepEqual(await ask({ payout_fee_mode: 'tier' }, { provider: noFeeData }), { ok: false, reason: 'fee unavailable' });
  });
});

describe('the allowance carries the fee', () => {
  beforeEach(() => {
    permissionCalls.plan.length = 0;
    permissionCalls.send.length = 0;
  });

  it('counts the payout and the fee together against what is left, and redeems both at once', async () => {
    const sender = AS.apiAllowanceSender({ platformId: PLATFORM, relayer: ethers.Wallet.createRandom(), log: quiet });
    const fee = { to: TREASURY, amount: 5n };
    const out = await sender.send({ supabase: fake.client, provider, accountId: ACCOUNT, wallet: WALLET, symbol: 'ETH', amount: 100n, to: ALICE_WALLET, fee, onBroadcast: async () => {} });
    assert.equal(out.route, 'permission');
    assert.equal(permissionCalls.plan[0].amount, 105n);
    assert.deepEqual([permissionCalls.send[0].amount, permissionCalls.send[0].fee], [100n, fee]);
  });

  it('without a fee, the payout alone, as before', async () => {
    const sender = AS.apiAllowanceSender({ platformId: PLATFORM, relayer: ethers.Wallet.createRandom(), log: quiet });
    await sender.send({ supabase: fake.client, provider, accountId: ACCOUNT, wallet: WALLET, symbol: 'ETH', amount: 100n, to: ALICE_WALLET, onBroadcast: async () => {} });
    assert.equal(permissionCalls.plan[0].amount, 100n);
    assert.equal(permissionCalls.send[0].fee, undefined);
  });
});

describe('the worker', () => {
  const MOVES = { queued: ['submitted', 'failed'], submitted: ['confirmed', 'claim_pending', 'failed'], claim_pending: ['confirmed', 'expired', 'refund_pending'] };
  function payout(over = {}) {
    return { id: 'po-1', platform_id: PLATFORM, key_id: 'key-1', kind: 'payout', state: 'queued', amount: String(10n ** 16n), asset: 'ETH', recipient_kind: 'username', recipient_ref: 'alice', reference: null, tx_hash: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over };
  }
  let worker;
  let details;
  function setup(platformOver = {}, payoutOver = {}) {
    details = [];
    fake = createFakeSupabase({
      api_platforms: [{ id: PLATFORM, account_id: ACCOUNT, display_name: 'Acme', wallet_address: WALLET, enabled: true, fee_bps: 0, payout_fee_mode: 'tier', claim_expiry_default_days: 30, claim_expiry_max_days: 30, ...platformOver }],
      api_keys: [{ id: 'key-1', revoked_at: null, scopes: ['read', 'payout'] }],
      api_control: [{ id: true, payouts_enabled: true }],
      api_platform_limits: [{ platform_id: PLATFORM, symbol: 'ETH', max_payout: String(10n ** 17n), daily_max: String(10n ** 18n) }],
      accounts: [{ id: ACCOUNT, daily_send_limit_eth: null }, { id: 'acct-alice', agent_wallet_address: ALICE_WALLET }],
      api_transactions: [payout(payoutOver)],
      api_allowances: [],
      fee_ledger: [],
    });
    Object.assign(seen, { executor: [], claims: [], daily: [], plans: [] });
    executorImpl = async (args) => {
      const sent = await args.permission.send({ supabase: fake.client, provider, accountId: ACCOUNT, wallet: WALLET, symbol: 'ETH', amount: 1n, to: ALICE_WALLET, onBroadcast: async () => {} });
      return sent && sent.route === 'permission' ? { ok: true, submitted: true, txHash: sent.txHash, transferId: 'tr-1' } : { ok: false, submitted: false, reason: 'ALLOWANCE', transferId: 'tr-1' };
    };
    const client = {
      from: (t) => fake.client.from(t),
      async rpc(name, args) {
        const r = fake.db.tables.api_transactions.find((x) => x.id === args.p_transaction_id);
        if (!r || !(MOVES[r.state] || []).includes(args.p_to_state)) return { data: null, error: { message: 'bad move' } };
        details.push([args.p_to_state, args.p_detail]);
        r.state = args.p_to_state;
        return { data: 'evt', error: null };
      },
    };
    worker = W.makeWorker({ supabase: client, provider, chain, notifyAccount: async () => {}, requestPaymentNotice: async () => 'sent', env, log: quiet });
  }
  const row = () => fake.db.tables.api_transactions[0];

  it('a direct payout: the fee on the plan for every check, on the payout record, and the daily limit holds the total', async () => {
    setup();
    assert.equal(await worker.processPayout({ ...row() }), 'confirmed');
    const plan = seen.executor[0].plan;
    assert.deepEqual([plan.fee.kind, plan.fee.feeUnits], ['api_payout', String(ETH_FEE)]);
    assert.equal(seen.plans[0], plan, 'the funds check saw the fee');
    assert.equal(row().fee_amount, String(ETH_FEE));
    assert.deepEqual(seen.daily, [ethers.formatEther(10n ** 16n + ETH_FEE)]);
  });

  it('a claim payout: the fee goes to the hold', async () => {
    setup({}, { recipient_kind: 'phone', recipient_ref: '+2348012345678' });
    assert.equal(await worker.processPayout({ ...row() }), 'claim_pending');
    assert.deepEqual([seen.claims[0].fee.units, ethers.getAddress(seen.claims[0].fee.treasury)], [ETH_FEE, TREASURY]);
    assert.equal(row().fee_amount, String(ETH_FEE));
  });

  it('a platform set to none: no fee anywhere', async () => {
    setup({ payout_fee_mode: 'none' });
    assert.equal(await worker.processPayout({ ...row() }), 'confirmed');
    assert.equal(seen.executor[0].plan.fee, undefined);
    assert.equal(row().fee_amount, null);
  });

  it('nothing went out: the fee is cleared from the record', async () => {
    setup();
    executorImpl = async () => ({ ok: false, submitted: false, reason: 'other', transferId: 'tr-1' });
    assert.equal(await worker.processPayout({ ...row() }), 'failed');
    assert.equal(row().fee_amount, null);
  });

  it('the confirmed and claim_pending webhooks carry the fee, as the API shows it; none says null', async () => {
    setup();
    await worker.processPayout({ ...row() });
    assert.deepEqual(details.at(-1), ['confirmed', { tx_hash: HASH, fee: { amount: ethers.formatEther(ETH_FEE), asset: 'ETH' }, fee_payer: 'platform', net_amount: '0.01' }]);
    setup({}, { recipient_kind: 'phone', recipient_ref: '+2348012345678' });
    await worker.processPayout({ ...row() });
    assert.deepEqual(details.at(-1)[1].fee, { amount: ethers.formatEther(ETH_FEE), asset: 'ETH' });
    setup({ payout_fee_mode: 'none' });
    await worker.processPayout({ ...row() });
    assert.equal(details.at(-1)[1].fee, null);
  });

  it('the reconciler: a payout found reverted charged nothing, so its fee is cleared; one that landed reports its fee', async () => {
    const old = new Date(Date.now() - 60 * 60e3).toISOString();
    setup({}, { state: 'submitted', tx_hash: HASH, fee_amount: '500', updated_at: old });
    worker = W.makeWorker({ supabase: { from: (t) => fake.client.from(t), rpc: async (n, a) => { details.push([a.p_to_state, a.p_detail]); row().state = a.p_to_state; return { data: 'evt', error: null }; } }, provider: { ...provider, getTransactionReceipt: async () => ({ status: 0 }) }, chain, env, log: quiet });
    await worker.reconcile();
    assert.equal(row().fee_amount, null);
    assert.equal(row().state, 'failed');
    setup({}, { state: 'submitted', tx_hash: HASH, fee_amount: '500', updated_at: old });
    worker = W.makeWorker({ supabase: { from: (t) => fake.client.from(t), rpc: async (n, a) => { details.push([a.p_to_state, a.p_detail]); row().state = a.p_to_state; return { data: 'evt', error: null }; } }, provider: { ...provider, getTransactionReceipt: async () => ({ status: 1 }) }, chain, env, log: quiet });
    await worker.reconcile();
    assert.deepEqual(details.at(-1), ['confirmed', { tx_hash: HASH, fee: { amount: ethers.formatEther(500n), asset: 'ETH' }, fee_payer: 'platform', net_amount: '0.01' }]);
    assert.equal(row().fee_amount, '500');
  });

  it('a claim the recipient took: its confirmed webhook carries the fee too', async () => {
    const old = new Date(Date.now() - 60 * 60e3).toISOString();
    setup({}, { state: 'claim_pending', claim_id: 'cl-1', fee_amount: '500', recipient_kind: 'phone', updated_at: old });
    claimRow = { id: 'cl-1', status: 'claimed', api_transaction_id: 'po-1', claim_tx_hash: HASH };
    try {
      await worker.watchClaims();
    } finally {
      claimRow = null;
    }
    assert.deepEqual(details.at(-1), ['confirmed', { claim_tx_hash: HASH, fee: { amount: ethers.formatEther(500n), asset: 'ETH' }, fee_payer: 'platform', net_amount: '0.01' }]);
    // Paid by the recipient: what they received is the amount less the fee.
    setup({}, { state: 'claim_pending', claim_id: 'cl-1', fee_amount: '500', fee_payer: 'recipient', recipient_kind: 'phone', updated_at: old });
    claimRow = { id: 'cl-1', status: 'claimed', api_transaction_id: 'po-1', claim_tx_hash: HASH };
    try {
      await worker.watchClaims();
    } finally {
      claimRow = null;
    }
    assert.deepEqual(details.at(-1)[1], { claim_tx_hash: HASH, fee: { amount: ethers.formatEther(500n), asset: 'ETH' }, fee_payer: 'recipient', net_amount: ethers.formatEther(10n ** 16n - 500n) });
  });

  it('the reads that report a fee ask for it', () => {
    const worker = read('lib/api/payoutWorker.js');
    assert.ok(worker.includes(".select('id, state, tx_hash, recipient_kind, asset, amount, fee_amount, fee_payer')"));
    assert.ok(worker.includes(".select('id, state, platform_id, claim_id, cancel_requested_at, refund_tx_hash, updated_at, asset, amount, fee_amount, fee_payer')"));
  });

  it('paid by the recipient, direct: the plan sends the amount less the fee, the limits hold the amount, the person is told what arrived', async () => {
    setup({}, { fee_payer: 'recipient' });
    const told = [];
    worker = W.makeWorker({
      supabase: { from: (t) => fake.client.from(t), rpc: async (n, a) => { details.push([a.p_to_state, a.p_detail]); row().state = a.p_to_state; return { data: 'evt', error: null }; } },
      provider,
      chain,
      notifyAccount: async (id, text) => told.push(text),
      requestPaymentNotice: async () => 'sent',
      env,
      log: quiet,
    });
    row().state = 'queued';
    assert.equal(await worker.processPayout({ ...row() }), 'confirmed');
    const net = ethers.formatEther(10n ** 16n - ETH_FEE);
    const plan = seen.executor[0].plan;
    assert.deepEqual([plan.input.amount, plan.fee.feeFromAmount, plan.fee.totalUnits], [net, true, String(10n ** 16n)]);
    assert.equal(seen.plans[0], plan, 'the funds check saw the net amount and the fee');
    assert.deepEqual(seen.daily, ['0.01'], 'the account limit holds the amount, not more');
    assert.equal(row().fee_amount, String(ETH_FEE));
    assert.deepEqual(details.at(-1)[1], { tx_hash: HASH, fee: { amount: ethers.formatEther(ETH_FEE), asset: 'ETH' }, fee_payer: 'recipient', net_amount: net });
    assert.ok(told.some((text) => text.includes(net)), 'the person is told what arrived');
  });

  it('paid by the recipient, a claim: the hold is the amount less the fee', async () => {
    setup({}, { fee_payer: 'recipient', recipient_kind: 'phone', recipient_ref: '+2348012345678' });
    assert.equal(await worker.processPayout({ ...row() }), 'claim_pending');
    assert.equal(seen.claims[0].amountEth, ethers.formatEther(10n ** 16n - ETH_FEE));
    assert.equal(seen.claims[0].fee.units, ETH_FEE);
    assert.equal(details.at(-1)[1].fee_payer, 'recipient');
  });

  it('paid by the recipient, an amount not above the fee: fails, nothing sent, no fee recorded', async () => {
    setup({}, { fee_payer: 'recipient', amount: String(ETH_FEE) });
    assert.equal(await worker.processPayout({ ...row() }), 'failed');
    assert.deepEqual([row().error_code, row().fee_amount ?? null, seen.executor.length], ['amount_below_fee', null, 0]);
  });

  it('a fee that cannot be worked out: handed back, nothing sent', async () => {
    setup();
    worker = W.makeWorker({ supabase: { from: (t) => fake.client.from(t), rpc: async () => ({ data: 'evt', error: null }) }, provider, chain, env: { ...env, FEE_TREASURY_ADDRESS: '' }, log: quiet });
    assert.equal(await worker.processPayout({ ...row() }), 'later');
    assert.equal(seen.executor.length, 0);
  });
});

describe('what the platform sees and how Flizy sets it', () => {
  it('the Developers page says what each payout costs, or that there is none', () => {
    const cfg = fees.feeConfig(ON);
    assert.ok(cfg);
    const by = ', paid by the recipient unless you choose to pay it';
    assert.equal(PT.payoutFeeText('tier', 0, ON), '$0.02 per payout up to $100.00, plus $0.01 per started $100.00' + by);
    assert.equal(PT.payoutFeeText('bps', 50, ON), '0.5% of each payout' + by);
    assert.equal(PT.payoutFeeText('bps', 100, ON), '1% of each payout' + by);
    assert.equal(PT.payoutFeeText('none', 0, ON), 'None');
    assert.equal(PT.payoutFeeText('tier', 0, {}), 'None while Flizy fees are off');
    assert.match(read('web/components/AccountDevelopers.tsx'), /<Row name="Payout fee" value=\{platform\.payoutFee\} \/>/);
  });

  it('only Flizy sets it: the platform script takes a mode, and bps only with its rate', () => {
    const script = read('scripts/api-platform.mjs');
    assert.match(script, /case 'payout-fee': \{/);
    assert.match(script, /if \(!\['tier', 'bps', 'none'\]\.includes\(mode\)\) throw new Error\('--mode is tier, bps or none'\);/);
    assert.match(script, /if \(mode === 'bps'\) patch\.fee_bps = intFlag\('--bps', 0, 1, 1000\);/);
    const sql = read('supabase/migrations/20261116150000_api_payout_fee.sql');
    assert.match(sql, /check \(payout_fee_mode in \('tier', 'bps', 'none'\) and \(payout_fee_mode <> 'bps' or fee_bps > 0\)\)/);
  });
});

describe('what the API shows a platform', () => {
  const base = { id: 'x', state: 'confirmed', amount: '25000000', asset: 'TUSD', recipient_kind: 'username', recipient_ref: 'ada', reference: null, metadata: null, tx_hash: null, error_code: null, claim_url: null, claim_expires_at: null, refund_tx_hash: null, cancel_requested_at: null, created_at: 'a', updated_at: 'a' };

  it('each payout shows its fee in its asset, or null', () => {
    assert.deepEqual(AP.payoutView({ ...base, fee_amount: '20000' }).fee, { amount: '0.02', asset: 'tUSD' });
    assert.deepEqual(AP.payoutView({ ...base, asset: 'ETH', amount: '1', fee_amount: String(ETH_FEE) }).fee, { amount: ethers.formatEther(ETH_FEE), asset: 'ETH' });
    for (const fee_amount of [null, undefined, '', 'x']) assert.equal(AP.payoutView({ ...base, fee_amount }).fee, null, String(fee_amount));
    assert.match(AP.PAYOUT_COLUMNS, /\bfee_amount\b/);
  });

  it('gross and net, by who pays: null until the payout is sent, and for one that failed', () => {
    const fee = { fee_amount: '20000' };
    const show = (over) => {
      const v = AP.payoutView({ ...base, ...fee, ...over });
      return [v.fee_payer, v.net_amount, v.gross_amount];
    };
    assert.deepEqual(show({ fee_payer: 'recipient' }), ['recipient', '24.98', '25']);
    assert.deepEqual(show({ fee_payer: 'platform' }), ['platform', '25', '25.02']);
    // A row from before the column: charged to the platform.
    assert.deepEqual(show({ fee_payer: undefined }), ['platform', '25', '25.02']);
    assert.deepEqual(show({ fee_payer: 'recipient', fee_amount: null }), ['recipient', '25', '25']);
    for (const state of ['accepted', 'queued', 'failed']) assert.deepEqual(show({ fee_payer: 'recipient', state, fee_amount: null }), ['recipient', null, null], state);
    for (const state of ['submitted', 'claim_pending', 'expired', 'refund_pending', 'refunded']) assert.equal(show({ fee_payer: 'recipient', state })[1], '24.98', state);
    assert.match(AP.PAYOUT_COLUMNS, /\bfee_payer\b/);
  });

  it('the request names who pays: the recipient unless it says platform; anything else is refused', () => {
    const req = (over) => ({ amount: '1', asset: 'tUSD', recipient: { type: 'username', value: 'ada' }, ...over });
    assert.equal(AP.parsePayoutRequest(req({})).feePayer, 'recipient');
    assert.equal(AP.parsePayoutRequest(req({ fee_payer: 'recipient' })).feePayer, 'recipient');
    assert.equal(AP.parsePayoutRequest(req({ fee_payer: 'platform' })).feePayer, 'platform');
    for (const fee_payer of ['Platform', 'sender', 1, true, {}]) {
      assert.throws(() => AP.parsePayoutRequest(req({ fee_payer })), (e) => e.code === 'invalid_fee_payer', String(fee_payer));
    }
    assert.deepEqual(AP.FEE_PAYERS, PF.FEE_PAYERS);
  });

  it('the route always writes who pays, so the column default (the older platform) never decides it', () => {
    const route = read('web/app/api/v1/payouts/route.ts');
    assert.match(route, /fee_payer: parsed\.feePayer,\n/);
    assert.match(route, /request: \{ asset: parsed\.symbol, amount: parsed\.amount\.toString\(\), recipient_type: parsed\.recipient\.type, fee_payer: parsed\.feePayer \}/);
    const sql = read('supabase/migrations/20261202120000_api_fee_payer.sql');
    assert.match(sql, /update public\.api_transactions set fee_payer = 'platform' where fee_payer is null;/);
    assert.match(sql, /alter column fee_payer set default 'platform';/);
    assert.match(sql, /check \(fee_payer in \('recipient', 'platform'\)\)/);
  });

  it('a large payout is sent to the owner the way key notices are: verified email, else chat', () => {
    const route = read('web/app/api/v1/payouts/route.ts');
    assert.match(route, /await keyNoticeSender\(db\)\(plat\.account_id, largePayoutMail\(/);
    assert.doesNotMatch(route, /mailOwner/);
  });

  it('the guides say it, at the rate the fee settings default to', () => {
    const guide = read('docs-site/guides/payouts.mdx');
    assert.match(guide, /## Fees/);
    assert.equal(fees.DEFAULTS.FEE_P2P_BASE_USD, '0.02');
    assert.equal(fees.DEFAULTS.FEE_P2P_STEP_USD, '0.01');
    assert.equal(fees.DEFAULTS.FEE_P2P_STEP_SIZE_USD, '100');
    assert.match(guide, /by default it is \$0\.02 per payout up to \$100, plus \$0\.01 for each started \$100 above that\./);
    assert.match(read('docs-site/guides/webhooks.mdx'), /`payout\.confirmed` and `payout\.claim_pending` also carry `fee`/);
  });
});

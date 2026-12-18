/**
 * The six loops that move money each gained one line: markTick in the finally
 * block of the loop. These tests drive every one of those loops through its
 * real start function, twice, against the same failing database and RPC:
 * once with markTick stubbed out (as if the line were absent) and once live.
 * Every database call, RPC call, log line and unhandled rejection must be the
 * same in both runs; only the heartbeat timestamp may differ.
 */

const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');

const H = require('../lib/heartbeat');
const { startLimitOrderWatcher } = require('../lib/limitOrders');
const { startReconciler } = require('../lib/reconcile');
const { startClaimExpiryWorker } = require('../lib/claimExpiry');
const { startApprovalWorker } = require('../lib/custody/approvals');
const { startApiPayoutWorker } = require('../lib/api/payoutWorker');
const { startApiPaymentWatcher } = require('../lib/api/paymentWatcher');

const chain = { chainId: 91342, name: 'test chain', explorer: 'https://explorer.example.test' };
const quiet = { log() {}, info() {}, warn() {}, error() {} };

/** A database and RPC that record every call and then fail, the same way every time. */
function failingWorld(trace) {
  const supabase = {
    from(table) {
      trace.push(['db.from', table]);
      throw new Error('database unavailable');
    },
    rpc(fn) {
      trace.push(['db.rpc', fn]);
      throw new Error('database unavailable');
    },
  };
  const provider = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'then') return undefined;
        return (...args) => {
          trace.push(['rpc', String(prop), args.length]);
          return Promise.reject(new Error('rpc unavailable'));
        };
      },
    }
  );
  return { supabase, provider };
}

async function settle() {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Start a loop under fake timers, run `ticks` intervals, and return what it did.
 * live=false stubs markTick out, which is the loop as it was before the line.
 */
async function drive({ name, intervalMs, start, live, ticks = 2 }) {
  const trace = [];
  const real = H.markTick;
  let marks = 0;
  H.markTick = live
    ? (n) => {
        marks += 1;
        real(n);
      }
    : () => {};
  const saved = { log: console.log, warn: console.warn, error: console.error };
  for (const level of Object.keys(saved)) {
    console[level] = (...args) => trace.push([`console.${level}`, args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')]);
  }
  const onRejection = (reason) => trace.push(['unhandledRejection', reason && reason.message]);
  process.on('unhandledRejection', onRejection);
  H.resetLoops();
  H.registerLoop(name, intervalMs, 0);
  mock.timers.enable({ apis: ['setInterval'] });
  let timer;
  try {
    timer = start(failingWorld(trace));
    for (let i = 0; i < ticks; i += 1) {
      mock.timers.tick(intervalMs);
      await settle();
    }
  } finally {
    if (timer) clearInterval(timer);
    mock.timers.reset();
    await settle();
    process.off('unhandledRejection', onRejection);
    Object.assign(console, saved);
    H.markTick = real;
  }
  const state = H.loopState(name);
  H.resetLoops();
  return { trace, marks, lastTickAt: state.lastTickAt };
}

const LOOPS = [
  {
    name: 'limit-orders',
    intervalMs: 15_000,
    start: ({ supabase, provider }) => startLimitOrderWatcher({ supabase, provider, chain, intervalMs: 15_000 }),
  },
  {
    name: 'reconciler',
    intervalMs: 60_000,
    start: ({ supabase, provider }) => startReconciler({ supabase, provider }),
  },
  {
    name: 'claim-expiry',
    intervalMs: 10 * 60_000,
    start: ({ supabase, provider }) =>
      startClaimExpiryWorker({ supabase, provider, chain, env: {}, notifyAccount: async () => {}, log: quiet, refund: async () => ({}), claims: {} }),
  },
  {
    name: 'passkey-approvals',
    intervalMs: 5_000,
    start: ({ supabase, provider }) => startApprovalWorker({ supabase, provider, intervalMs: 5_000 }),
  },
  {
    name: 'api-payouts',
    intervalMs: 5_000,
    start: ({ supabase, provider }) =>
      startApiPayoutWorker({
        supabase,
        provider,
        chain,
        env: { API_PAYOUTS_ENABLED: 'true' },
        notifyAccount: async () => {},
        requestPaymentNotice: async () => {},
        log: quiet,
        intervalMs: 5_000,
      }),
  },
  {
    name: 'payment-watcher',
    intervalMs: 15_000,
    start: ({ supabase, provider }) => startApiPaymentWatcher({ supabase, provider, chain, log: quiet, intervalMs: 15_000 }),
  },
];

describe('money loops behave the same with markTick present', () => {
  for (const loop of LOOPS) {
    it(`${loop.name}: same calls, logs and outcomes; only the heartbeat timestamp moves`, async () => {
      const without = await drive({ ...loop, live: false });
      const withTick = await drive({ ...loop, live: true });

      assert.deepEqual(withTick.trace, without.trace);
      // Two intervals, two finished ticks, each marked once.
      assert.equal(withTick.marks, 2);
      assert.equal(without.marks, 0);
      assert.ok(withTick.lastTickAt > 0, 'the live run moved the timestamp');
      assert.equal(without.lastTickAt, 0, 'the stubbed run left it alone');
    });
  }

  it('the comparison is not vacuous: the loops reached the database or the RPC', async () => {
    let reached = 0;
    for (const loop of LOOPS) {
      const run = await drive({ ...loop, live: true });
      if (run.trace.some(([kind]) => kind.startsWith('db.') || kind === 'rpc')) reached += 1;
    }
    assert.equal(reached, LOOPS.length, `${reached} of ${LOOPS.length} loops touched the fakes`);
  });

});

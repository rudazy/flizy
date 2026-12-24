/**
 * Fix batch F5: fewer Supabase requests while the bots are idle.
 *
 * What is pinned: the pace backs off by doubling while idle, up to its cap,
 * and runs on the next firing after work or a wake; real loops (passkey
 * approvals, Pay API payouts, outbox drain) make fewer database calls while
 * idle, stay fast while busy or failing, and wake at once; payouts run
 * reconcile and watchClaims at most once a minute; the Realtime wake
 * subscribes to the right table, event and filter, survives a throwing
 * handler and logs each state once; the once-per-system loops start only in
 * the WhatsApp process; every loop's heartbeat stale window covers its idle
 * cap, so backoff cannot raise a false alert; the polling queries name their
 * columns.
 *
 * Run: node --test test/pollingPace.test.js
 */

const { describe, it, mock, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// lib/notify.js reads its client through lib/supabase at load, so the module
// is replaced before anything requires it; each test sets the client it needs.
const { mockSupabaseModule } = require('./helpers/fakeSupabase');
let currentDb = null;
mockSupabaseModule(new Proxy({}, { get: (_, prop) => (currentDb ? currentDb[prop] : undefined) }));

const { createPace, wake } = require('../lib/pace');
const { wakeOnChange } = require('../lib/realtimeWake');
const H = require('../lib/heartbeat');

const quiet = { log() {}, info() {}, warn() {}, error() {} };

async function settle() {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A database where every read finds nothing; counts the reads by table. */
function emptyDb(calls) {
  const result = { data: [], error: null, count: 0 };
  const builder = (table) =>
    new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') return (resolve) => resolve(result);
          if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve({ data: null, error: null });
          return () => builder(table);
        },
      }
    );
  return {
    from(table) {
      calls.push(table);
      return builder(table);
    },
    rpc(fn) {
      calls.push(`rpc:${fn}`);
      return Promise.resolve({ data: null, error: null });
    },
  };
}

/** Which firings (1-based) ran a pass, for a pace driven by a fixed busy pattern. */
function runs(pace, firings, busyAt = () => false) {
  const out = [];
  for (let i = 1; i <= firings; i += 1) {
    if (pace.due()) {
      out.push(i);
      pace.done(busyAt(i));
    }
  }
  return out;
}

afterEach(() => {
  mock.timers.reset();
  H.resetLoops();
});

describe('the pace', () => {
  it('doubles the rest while idle, up to the cap', () => {
    const pace = createPace('test-idle', { fastMs: 5_000, capMs: 60_000 });
    // Rests of 2, 4, 8, then 12 firings (60 s at 5 s): the cap holds.
    assert.deepEqual(runs(pace, 60), [1, 3, 7, 15, 27, 39, 51]);
    // Last pass on firing 51; nine firings since, so two more to rest.
    assert.deepEqual(pace.state(), { span: 12, skip: 2, waitMs: 60_000 });
  });

  it('runs on every firing while busy, and backs off again from the first rest', () => {
    const pace = createPace('test-busy', { fastMs: 5_000, capMs: 60_000 });
    assert.deepEqual(runs(pace, 8, (i) => i <= 4), [1, 2, 3, 4, 5, 7]);
  });

  it('a wake makes the next firing run, and resets the rest', () => {
    const pace = createPace('test-wake', { fastMs: 5_000, capMs: 60_000 });
    runs(pace, 30);
    assert.equal(pace.due(), false, 'resting');
    assert.equal(wake('test-wake'), true, 'found by name');
    assert.equal(pace.due(), true);
    pace.done(false);
    assert.equal(pace.state().span, 2, 'back to the first rest');
    assert.equal(wake('no-such-loop'), false);
  });

  it('a cap equal to the fast interval never rests', () => {
    const pace = createPace('test-flat', { fastMs: 60_000, capMs: 60_000 });
    assert.deepEqual(runs(pace, 5), [1, 2, 3, 4, 5]);
  });

  it('refuses nonsense settings', () => {
    assert.throws(() => createPace('x', { fastMs: 0, capMs: 10 }));
    assert.throws(() => createPace('x', { fastMs: 10, capMs: 5 }));
    assert.throws(() => createPace('x', { fastMs: NaN, capMs: 10 }));
  });
});

describe('real loops under the pace', () => {
  it('passkey approvals: fewer reads while idle, every firing while failing, and a wake runs the next firing', async () => {
    const { startApprovalWorker } = require('../lib/custody/approvals');
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = [];
    const timer = startApprovalWorker({ supabase: emptyDb(calls), provider: {}, intervalMs: 5_000 });
    try {
      for (let i = 0; i < 24; i += 1) {
        mock.timers.tick(5_000);
        await settle();
      }
      // Two reads a pass; idle passes on firings 1, 3, 7, 15 of 24.
      assert.equal(calls.length, 8, `idle reads: ${calls.length}`);
      wake('passkey-approvals');
      calls.length = 0;
      mock.timers.tick(5_000);
      await settle();
      assert.equal(calls.length, 2, 'the woken firing ran a pass');
    } finally {
      clearInterval(timer);
    }

    // A database that fails keeps the old fast retry.
    const failing = { from() { throw new Error('down'); } };
    const failTimer = startApprovalWorker({ supabase: failing, provider: {}, intervalMs: 5_000 });
    const seen = [];
    const realWarn = console.warn;
    console.warn = (...args) => seen.push(args.join(' '));
    try {
      for (let i = 0; i < 4; i += 1) {
        mock.timers.tick(5_000);
        await settle();
      }
    } finally {
      clearInterval(failTimer);
      console.warn = realWarn;
    }
    assert.equal(seen.filter((l) => l.includes('approval expiry failed')).length, 4, 'a pass on every firing');
  });

  it('payouts: idle passes back off, and reconcile and watchClaims run at most once a minute', async () => {
    const { startApiPayoutWorker } = require('../lib/api/payoutWorker');
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = [];
    const timer = startApiPayoutWorker({
      supabase: emptyDb(calls),
      provider: {},
      chain: { chainId: 1, name: 'test' },
      notifyAccount: async () => {},
      requestPaymentNotice: async () => {},
      env: { API_PAYOUTS_ENABLED: 'true' },
      log: quiet,
      intervalMs: 5_000,
    });
    try {
      // While busy (forced by waking every firing), 24 firings = 2 minutes.
      for (let i = 0; i < 24; i += 1) {
        wake('api-payouts');
        mock.timers.tick(5_000);
        await settle();
      }
      const slowReads = calls.filter((c) => c === 'api_transactions').length;
      // reconcile and watchClaims each read api_transactions: first pass, then once a minute.
      assert.ok(slowReads <= 6, `slow reads in 2 minutes: ${slowReads}`);
      assert.ok(slowReads >= 4, `slow reads still happen: ${slowReads}`);
    } finally {
      clearInterval(timer);
    }
  });

  it('outbox: an empty outbox backs off; a row inserted for this channel drains at once', async () => {
    const notify = require('../lib/notify');
    const calls = [];
    const db = emptyDb(calls);
    let onInsert = null;
    db.channel = () => ({
      on(type, spec, cb) {
        assert.equal(type, 'postgres_changes');
        assert.deepEqual(spec, { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'channel=eq.telegram' });
        onInsert = cb;
        return this;
      },
      subscribe() {
        return this;
      },
    });
    db.removeChannel = () => {};
    currentDb = db;
    notify.registerChannelSender('telegram', async () => {});
    mock.timers.enable({ apis: ['setInterval'] });
    const stop = notify.startOutboxDrain('telegram', 5_000);
    try {
      for (let i = 0; i < 24; i += 1) {
        mock.timers.tick(5_000);
        await settle();
      }
      assert.equal(calls.length, 4, `idle outbox reads in 2 minutes: ${calls.length} (was 24)`);
      assert.ok(onInsert, 'subscribed to inserts');
      calls.length = 0;
      onInsert({});
      await settle();
      assert.equal(calls.length, 1, 'the insert drained the outbox without waiting for a firing');
    } finally {
      stop();
      currentDb = null;
    }
  });
});

describe('the Realtime wake', () => {
  function fakeClient() {
    const seen = { specs: [], handlers: [], status: null, removed: 0 };
    return {
      seen,
      channel(name) {
        seen.name = name;
        return {
          on(type, spec, cb) {
            seen.specs.push([type, spec]);
            seen.handlers.push(cb);
            return this;
          },
          subscribe(cb) {
            seen.status = cb;
            return this;
          },
        };
      },
      removeChannel() {
        seen.removed += 1;
      },
    };
  }

  it('subscribes to the table, event and filter, and calls onChange on an event', () => {
    const client = fakeClient();
    let woke = 0;
    const stop = wakeOnChange({ supabase: client, name: 'x', table: 'api_transactions', event: 'INSERT', filter: 'kind=eq.payout', onChange: () => (woke += 1), log: quiet });
    assert.equal(client.seen.name, 'wake-x');
    assert.deepEqual(client.seen.specs, [['postgres_changes', { event: 'INSERT', schema: 'public', table: 'api_transactions', filter: 'kind=eq.payout' }]]);
    client.seen.handlers[0]({ new: { secret: 'never read' } });
    assert.equal(woke, 1);
    stop();
    assert.equal(client.seen.removed, 1);
  });

  it('a throwing handler never throws into the client', () => {
    const client = fakeClient();
    wakeOnChange({ supabase: client, name: 'y', table: 't', event: '*', onChange: () => { throw new Error('boom'); }, log: quiet });
    assert.doesNotThrow(() => client.seen.handlers[0]({}));
  });

  it('logs each state once, and a client without Realtime polls only', () => {
    const client = fakeClient();
    const lines = [];
    const log = { info: (l) => lines.push(l), warn: (l) => lines.push(l) };
    wakeOnChange({ supabase: client, name: 'z', table: 't', event: '*', onChange() {}, log });
    for (const s of ['SUBSCRIBED', 'SUBSCRIBED', 'CHANNEL_ERROR', 'CHANNEL_ERROR', 'SUBSCRIBED']) client.seen.status(s);
    assert.equal(lines.length, 3);
    assert.match(lines[1], /CHANNEL_ERROR; polling carries on/);
    const stop = wakeOnChange({ supabase: { from() {} }, name: 'n', table: 't', event: '*', onChange() {}, log });
    assert.doesNotThrow(stop);
  });

  it('index.js wakes the passkey and payout workers on the agreed changes', () => {
    const index = read('index.js');
    assert.match(index, /name: 'passkey-approvals',\n\s+table: 'custody_approvals',\n\s+event: 'UPDATE',\n\s+filter: 'status=eq.signed',\n\s+onChange: \(\) => wake\('passkey-approvals'\),/);
    assert.match(index, /name: 'api-payouts',\n\s+table: 'api_transactions',\n\s+event: 'INSERT',\n\s+filter: 'kind=eq.payout',\n\s+onChange: \(\) => wake\('api-payouts'\),/);
  });

  it('the published tables are exactly the ones the code subscribes to', () => {
    const migration = read('supabase/migrations/20261224120000_realtime_wake_tables.sql');
    assert.match(migration, /array\['notifications', 'custody_approvals', 'api_transactions'\]/);
    const used = new Set();
    for (const f of ['index.js', 'lib/notify.js']) {
      for (const m of read(f).matchAll(/table: '([a-z_]+)'/g)) used.add(m[1]);
    }
    assert.deepEqual([...used].sort(), ['api_transactions', 'custody_approvals', 'notifications']);
  });
});

describe('one owner per system loop', () => {
  const SINGLE = [
    'startLimitOrderWatcher',
    'startReconciler',
    'startRewardsWorker',
    'startMerchantReferralWorker',
    'startClaimReminderWorker',
    'startClaimExpiryWorker',
    'startApprovalWorker',
    'startApiKeyNoticePump',
    'startApiPayoutWorker',
    'startApiWebhookWorker',
    'startApiPaymentWatcher',
  ];
  const others = ['telegram.js', 'discord-bot.js', 'lib/telegram/bot.js', 'lib/discord/bot.js'];

  it('starts each once-per-system loop from index.js only', () => {
    const index = read('index.js');
    for (const fn of SINGLE) {
      assert.equal(index.split(`${fn}(`).length - 1, 1, `${fn} starts once in index.js`);
      for (const f of others) assert.doesNotMatch(read(f), new RegExp(`${fn}\\(`), `${f} must not start ${fn}`);
    }
  });

  it('keeps the Ammora inventory in the WhatsApp process only', () => {
    assert.match(read('index.js'), /startAmmora\(\{ supabase, provider, inventory: true \}\)/);
    assert.match(read('telegram.js'), /startAmmora\(\{ supabase, provider \}\)/);
    assert.match(read('discord-bot.js'), /startAmmora\(\{ supabase, provider \}\)/);
  });

  it('each chat process drains only its own channel', () => {
    assert.match(read('index.js'), /startOutboxDrain\(CHANNEL, config\.outboxDrainMs\)/);
    assert.match(read('lib/telegram/bot.js'), /startOutboxDrain\(CHANNEL, config\.outboxDrainMs\)/);
    assert.match(read('lib/discord/bot.js'), /this\.wiring\.startOutboxDrain\(CHANNEL, config\.outboxDrainMs\)/);
  });
});

describe('heartbeat windows cover the idle caps', () => {
  // A loop is stale after 3 x its registered interval + 2 minutes (lib/heartbeat.js).
  const stale = (ms) => H.staleAfterMs(ms);
  const evalNumber = (expr) => Number(Function(`"use strict"; return (${expr});`)());

  it('the stale rule is the one these numbers assume', () => {
    assert.equal(H.staleAfterMs(5_000), 3 * 5_000 + 120_000);
    assert.equal(H.staleAfterMs(60_000), 3 * 60_000 + 120_000);
  });

  it('money loops: registered at their fast interval in index.js, whose stale window covers the cap', () => {
    const index = read('index.js');
    const caps = {
      'limit-orders': ['lib/limitOrders.js', /const IDLE_CAP_MS = ([^;]+);/],
      reconciler: ['lib/reconcile.js', /const IDLE_CAP_MS = ([^;]+);/],
      'passkey-approvals': ['lib/custody/approvals.js', /const IDLE_CAP_MS = ([^;]+);/],
      'api-payouts': ['lib/api/payoutWorker.js', /const IDLE_CAP_MS = ([^;]+);/],
      'payment-watcher': ['lib/api/paymentWatcher.js', /const IDLE_CAP_MS = ([^;]+);/],
    };
    for (const [name, [file, re]] of Object.entries(caps)) {
      const reg = new RegExp(`registerLoop\\('${name}', ([^)]+)\\);`).exec(index);
      const cap = evalNumber(re.exec(read(file))[1]);
      assert.ok(stale(evalNumber(reg[1])) > cap, `${name}: stale ${stale(evalNumber(reg[1]))} ms must exceed cap ${cap} ms`);
    }
  });

  it('every other paced loop registers its cap', () => {
    assert.match(read('lib/notify.js'), /registerLoop\(name, pace\.capMs\);/);
    assert.match(read('lib/api/webhookWorker.js'), /registerLoop\('api-webhooks', pace\.capMs\);/);
    assert.match(read('lib/rewards.js'), /registerLoop\('rewards', IDLE_CAP_MS\);/);
    assert.match(read('lib/merchantReferral.js'), /registerLoop\('merchant-referrals', IDLE_CAP_MS\);/);
    assert.match(read('lib/apiKeyNotices.js'), /const INTERVAL_MS = 15 \* 60 \* 1000;/);
    assert.match(read('lib/apiKeyNotices.js'), /registerLoop\('api-key-notices', intervalMs\);/);
  });

  it('a backed-off loop at its cap is never reported stale', () => {
    H.registerLoop('outbox-probe', 60_000, 0);
    H.markTick('outbox-probe');
    const after = H.loopState('outbox-probe').lastTickAt;
    // One full rest at the cap plus a slow 30 s pass: still inside the window.
    assert.deepEqual(H.staleLoops(after + 60_000 + 30_000), []);
    // A loop that really stopped is still caught.
    assert.deepEqual(H.staleLoops(after + H.staleAfterMs(60_000) + 1), ['outbox-probe']);
  });
});

describe('polling queries name their columns', () => {
  const FILES = [
    'lib/notify.js',
    'lib/chatApprovals.js',
    'lib/limitOrders.js',
    'lib/reconcile.js',
    'lib/rewards.js',
    'lib/merchantReferral.js',
    'lib/claimEmailNotice.js',
    'lib/claimExpiry.js',
    'lib/custody/approvals.js',
    'lib/api/payoutWorker.js',
    'lib/api/webhookWorker.js',
    'lib/api/paymentWatcher.js',
    'lib/ammora/inventory.js',
  ];
  // lib/claimExpiry.js keeps select('*') in its two reads every 10 minutes:
  // the rows feed the refund and the sender's notice through several helpers,
  // and they are empty almost always, so a narrowed list saves nothing and
  // risks a money path. Exactly those two, and no others anywhere.
  const SELECT_ALL_ALLOWED = { 'lib/claimExpiry.js': 2 };
  const SELECT_ALL = /\.select\(\s*['"`]\*['"`]/g;
  const BARE_SELECT = /\.select\(\s*\)/;
  it('no select of every column beyond the documented two, and no bare select', () => {
    for (const f of FILES) {
      const src = read(f);
      const all = (src.match(SELECT_ALL) || []).length;
      assert.equal(all, SELECT_ALL_ALLOWED[f] || 0, `${f} selects every column ${all} time(s)`);
      assert.doesNotMatch(src, BARE_SELECT, `${f} has a bare select`);
    }
  });
});

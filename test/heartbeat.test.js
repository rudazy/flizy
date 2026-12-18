const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const H = require('../lib/heartbeat');

const URL_OK = 'https://hc.example.test/ping/1b2c3d4e-secret-check-id';
const SECRET_PART = '1b2c3d4e-secret-check-id';

function captureLog() {
  const lines = [];
  const log = {
    log: (...a) => lines.push(['log', a.join(' ')]),
    warn: (...a) => lines.push(['warn', a.join(' ')]),
  };
  return { log, lines, text: () => lines.map((l) => l[1]).join('\n') };
}

function recorder({ fail = false, hang = false } = {}) {
  const calls = [];
  const ping = (url, body) => {
    calls.push({ url, body });
    if (hang) return new Promise(() => {});
    if (fail) return Promise.reject(new Error(`connect ECONNREFUSED for ${url}`));
    return Promise.resolve();
  };
  return { ping, calls };
}

const healthy = () => ({ ok: true });

describe('heartbeat health decision', () => {
  beforeEach(() => H.resetLoops());

  it('is healthy when the client is connected and no loop is registered', async () => {
    assert.deepEqual(await H.evaluateHealth({ checkClient: healthy }), { healthy: true, reason: 'ok' });
  });

  it('is unhealthy with the client reason when the client is not connected', async () => {
    const out = await H.evaluateHealth({ checkClient: () => ({ ok: false, reason: 'whatsapp state OPENING' }) });
    assert.deepEqual(out, { healthy: false, reason: 'whatsapp state OPENING' });
  });

  it('treats a throwing client check as unhealthy without using its error text', async () => {
    const out = await H.evaluateHealth({
      checkClient: async () => {
        throw new Error(`401 for ${URL_OK}`);
      },
    });
    assert.deepEqual(out, { healthy: false, reason: 'client check failed' });
  });

  it('treats a client check that never answers as unhealthy after the timeout', async () => {
    const out = await H.evaluateHealth({ checkClient: () => new Promise(() => {}), timeoutMs: 20 });
    assert.deepEqual(out, { healthy: false, reason: 'client check timed out' });
  });

  it('treats a missing or malformed client answer as not connected', async () => {
    assert.equal((await H.evaluateHealth({ checkClient: () => undefined })).healthy, false);
    assert.equal((await H.evaluateHealth({ checkClient: () => ({ ok: 'yes' }) })).healthy, false);
  });

  it('is healthy while a loop ticks inside its window, unhealthy once it goes stale', async () => {
    H.registerLoop('payouts', 5_000, 1_000_000);
    const window = H.staleAfterMs(5_000);
    assert.equal(window, 5_000 * 3 + 120_000);
    assert.equal((await H.evaluateHealth({ checkClient: healthy, now: 1_000_000 + window })).healthy, true);
    const stale = await H.evaluateHealth({ checkClient: healthy, now: 1_000_000 + window + 1 });
    assert.deepEqual(stale, { healthy: false, reason: 'loop stale: payouts' });
  });

  it('a finished tick makes a stale loop fresh again', async () => {
    H.registerLoop('outbox-telegram', 5_000, 0);
    assert.deepEqual(H.staleLoops(Date.now()), ['outbox-telegram']);
    H.markTick('outbox-telegram');
    assert.deepEqual(H.staleLoops(Date.now()), []);
  });

  it('names every stale loop and checks the client first', async () => {
    H.registerLoop('a', 1_000, 0);
    H.registerLoop('b', 1_000, 0);
    assert.equal((await H.evaluateHealth({ checkClient: healthy })).reason, 'loop stale: a, b');
    const down = await H.evaluateHealth({ checkClient: () => ({ ok: false, reason: 'discord gateway not ready' }) });
    assert.equal(down.reason, 'discord gateway not ready');
  });
});

describe('markTick', () => {
  beforeEach(() => H.resetLoops());

  it('is synchronous, returns nothing and ignores an unregistered name', () => {
    assert.equal(H.markTick('nobody'), undefined);
    assert.equal(H.loopState('nobody'), null);
  });

  it('never throws, whatever it is given', () => {
    for (const odd of [undefined, null, 0, {}, [], Symbol('s'), () => {}]) {
      assert.doesNotThrow(() => H.markTick(odd));
    }
  });

  it('only moves the timestamp of the named loop', () => {
    H.registerLoop('x', 1_000, 5);
    H.registerLoop('y', 1_000, 5);
    H.markTick('x');
    assert.ok(H.loopState('x').lastTickAt > 5);
    assert.equal(H.loopState('y').lastTickAt, 5);
    assert.equal(H.loopState('x').intervalMs, 1_000);
  });
});

describe('startHeartbeat', () => {
  beforeEach(() => H.resetLoops());

  it('a missing URL disables it with exactly one warning, and the bot carries on', () => {
    const c = captureLog();
    const hb = H.startHeartbeat({ service: 'telegram', envName: 'HEARTBEAT_URL_TELEGRAM', checkClient: healthy, env: {}, log: c.log });
    assert.equal(hb, null);
    assert.equal(c.lines.length, 1);
    assert.equal(c.lines[0][0], 'warn');
    assert.match(c.lines[0][1], /HEARTBEAT_URL_TELEGRAM is not set, heartbeat disabled/);
  });

  it('a malformed or non-https URL disables it without printing the value', () => {
    for (const bad of ['not a url', `http://hc.example.test/ping/${SECRET_PART}`]) {
      const c = captureLog();
      const hb = H.startHeartbeat({ service: 'discord', envName: 'HEARTBEAT_URL_DISCORD', checkClient: healthy, env: { HEARTBEAT_URL_DISCORD: bad }, log: c.log });
      assert.equal(hb, null);
      assert.equal(c.lines.length, 1);
      assert.match(c.text(), /is not a valid https URL, heartbeat disabled/);
      assert.ok(!c.text().includes(SECRET_PART));
      assert.ok(!c.text().includes(bad));
    }
  });

  it('pings the check URL when healthy', async () => {
    const c = captureLog();
    const r = recorder();
    const hb = H.startHeartbeat({ service: 'whatsapp', envName: 'U', checkClient: healthy, env: { U: URL_OK }, ping: r.ping, log: c.log });
    try {
      await hb.beat();
      assert.deepEqual(r.calls, [{ url: URL_OK, body: '' }]);
    } finally {
      hb.stop();
    }
  });

  it('does not ping the check URL when unhealthy, only its fail endpoint, with the reason', async () => {
    const c = captureLog();
    const r = recorder();
    const reports = [];
    const hb = H.startHeartbeat({
      service: 'whatsapp',
      envName: 'U',
      checkClient: () => ({ ok: false, reason: 'whatsapp state CONFLICT' }),
      env: { U: URL_OK },
      ping: r.ping,
      report: (m) => reports.push(m),
      log: c.log,
    });
    try {
      await hb.beat();
      await hb.beat();
      assert.equal(r.calls.length, 2);
      for (const call of r.calls) {
        assert.equal(call.url, `${URL_OK}/fail`);
        assert.equal(call.body, 'whatsapp state CONFLICT');
      }
      // One line and one report per new reason, not one per interval.
      assert.equal(c.lines.filter((l) => /unhealthy/.test(l[1])).length, 1);
      assert.deepEqual(reports, ['heartbeat whatsapp unhealthy: whatsapp state CONFLICT']);
    } finally {
      hb.stop();
    }
  });

  it('a stale loop stops the healthy ping', async () => {
    const r = recorder();
    H.registerLoop('api-payouts', 5_000, 0);
    const hb = H.startHeartbeat({ service: 'whatsapp', envName: 'U', checkClient: healthy, env: { U: URL_OK }, ping: r.ping, log: captureLog().log });
    try {
      await hb.beat();
      assert.deepEqual(r.calls.map((x) => x.url), [`${URL_OK}/fail`]);
      assert.equal(r.calls[0].body, 'loop stale: api-payouts');
    } finally {
      hb.stop();
    }
  });

  it('logs recovery once and goes back to the healthy ping', async () => {
    const c = captureLog();
    const r = recorder();
    let ok = false;
    const hb = H.startHeartbeat({ service: 'discord', envName: 'U', checkClient: () => ({ ok, reason: 'discord gateway not ready' }), env: { U: URL_OK }, ping: r.ping, log: c.log });
    try {
      await hb.beat();
      ok = true;
      await hb.beat();
      await hb.beat();
      assert.deepEqual(r.calls.map((x) => x.url), [`${URL_OK}/fail`, URL_OK, URL_OK]);
      assert.equal(c.lines.filter((l) => /healthy again/.test(l[1])).length, 1);
    } finally {
      hb.stop();
    }
  });

  it('a failed ping never throws into the bot and warns once until pings get through', async () => {
    const c = captureLog();
    const r = recorder({ fail: true });
    const hb = H.startHeartbeat({ service: 'telegram', envName: 'U', checkClient: healthy, env: { U: URL_OK }, ping: r.ping, log: c.log });
    try {
      await assert.doesNotReject(hb.beat());
      await assert.doesNotReject(hb.beat());
      assert.equal(c.lines.filter((l) => /ping not delivered/.test(l[1])).length, 1);
    } finally {
      hb.stop();
    }
  });

  it('a ping that hangs holds only its own beat: the next one is skipped, never stacked', async () => {
    const r = recorder({ hang: true });
    const hb = H.startHeartbeat({ service: 'telegram', envName: 'U', checkClient: healthy, env: { U: URL_OK }, ping: r.ping, log: captureLog().log });
    try {
      void hb.beat();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(r.calls.length, 1, 'the first beat is waiting on its ping');
      // A second beat while the first is still waiting returns at once.
      await hb.beat();
      assert.equal(r.calls.length, 1);
    } finally {
      hb.stop();
    }
  });

  it('a report that throws does not stop the beat', async () => {
    const r = recorder();
    const hb = H.startHeartbeat({
      service: 'whatsapp',
      envName: 'U',
      checkClient: () => ({ ok: false, reason: 'x' }),
      env: { U: URL_OK },
      ping: r.ping,
      report: () => {
        throw new Error('sentry down');
      },
      log: captureLog().log,
    });
    try {
      await assert.doesNotReject(hb.beat());
      assert.equal(r.calls.length, 1);
    } finally {
      hb.stop();
    }
  });

  it('never writes the URL into a log line, in any path', async () => {
    const c = captureLog();
    const reports = [];
    for (const [checkClient, ping] of [
      [healthy, recorder().ping],
      [healthy, recorder({ fail: true }).ping],
      [() => ({ ok: false, reason: 'down' }), recorder({ fail: true }).ping],
      [async () => { throw new Error(URL_OK); }, recorder().ping],
    ]) {
      const hb = H.startHeartbeat({ service: 'whatsapp', envName: 'U', checkClient, env: { U: URL_OK }, ping, report: (m) => reports.push(m), log: c.log });
      try {
        await hb.beat();
        await hb.beat();
      } finally {
        hb.stop();
      }
    }
    const all = `${c.text()}\n${reports.join('\n')}`;
    assert.ok(c.lines.length > 0);
    assert.ok(!all.includes(SECRET_PART), 'the check id never reaches a log or report');
    assert.ok(!all.includes('hc.example.test'));
  });

  it('uses the interval from HEARTBEAT_INTERVAL_MS, and the default for a bad value', () => {
    const c = captureLog();
    const a = H.startHeartbeat({ service: 's', envName: 'U', checkClient: healthy, env: { U: URL_OK, HEARTBEAT_INTERVAL_MS: '30000' }, ping: recorder().ping, log: c.log });
    const b = H.startHeartbeat({ service: 's', envName: 'U', checkClient: healthy, env: { U: URL_OK, HEARTBEAT_INTERVAL_MS: '500' }, ping: recorder().ping, log: c.log });
    const d = H.startHeartbeat({ service: 's', envName: 'U', checkClient: healthy, env: { U: URL_OK }, ping: recorder().ping, log: c.log });
    try {
      assert.equal(a.intervalMs, 30_000);
      assert.equal(b.intervalMs, H.DEFAULT_INTERVAL_MS);
      assert.equal(d.intervalMs, 60_000);
      assert.equal(c.lines.filter((l) => /HEARTBEAT_INTERVAL_MS must be/.test(l[1])).length, 1);
    } finally {
      a.stop();
      b.stop();
      d.stop();
    }
  });
});

describe('default ping', () => {
  it('posts the body and resolves on a 2xx answer', async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, method: init.method, body: init.body, hasSignal: Boolean(init.signal) });
      return { ok: true, status: 200 };
    };
    await H.defaultPing(URL_OK, 'reason', { fetchImpl });
    assert.deepEqual(seen, [{ url: URL_OK, method: 'POST', body: 'reason', hasSignal: true }]);
  });

  it('rejects on a non-2xx answer, a network error or a timeout, with no URL in the error', async () => {
    const cases = [
      async () => ({ ok: false, status: 404 }),
      async () => {
        throw new TypeError(`fetch failed: ${URL_OK}`);
      },
      (url, init) =>
        new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    ];
    for (const fetchImpl of cases) {
      const err = await H.defaultPing(URL_OK, '', { fetchImpl, timeoutMs: 20 }).then(() => null, (e) => e);
      assert.ok(err, 'rejected');
      assert.ok(!String(err.message).includes(SECRET_PART));
    }
  });

  it('builds the fail endpoint from the check URL', () => {
    assert.equal(H.failUrlFor(URL_OK), `${URL_OK}/fail`);
    assert.equal(H.failUrlFor(`${URL_OK}/`), `${URL_OK}/fail`);
    assert.equal(H.failUrlFor('https://hc.example.test/ping/abc?x=1'), 'https://hc.example.test/ping/abc/fail?x=1');
  });
});

describe('site health endpoint', () => {
  it('answers 200 with {"ok":true}, no-store, and nothing else', async () => {
    const route = await import('../web/app/api/health/route.ts');
    const res = route.GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(await res.text(), '{"ok":true}');
    const head = route.HEAD();
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  });

  it('reads no database, environment or version', () => {
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'web', 'app', 'api', 'health', 'route.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /import\s/);
    assert.doesNotMatch(code, /process\.env|supabase|version|require\(/i);
  });
});

/**
 * Heartbeat to an external dead man's switch (a Healthchecks.io style check).
 *
 * Each bot process pings its own check URL on a fixed interval, and only while
 * it is healthy: its chat client is connected and able to send, and every
 * background loop registered in this process has finished a tick recently. When
 * the pings stop, the service alerts. Nothing here decides anything about
 * money, and nothing here can stop a bot from starting or running.
 *
 * Loops: a loop calls registerLoop(name, intervalMs) when it starts and
 * markTick(name) in the finally block of every tick. A tick that hangs leaves
 * the loop's running guard set, so every later tick skips silently; the stale
 * timestamp is what makes that visible. Ticks that end in an error still count,
 * because the loop is alive and the error is reported where it happens.
 *
 * The ping URLs are secrets: anyone holding one can silence or trigger the
 * alert. They are read from the environment, used only as fetch targets, and
 * never logged, reported or echoed in an error message.
 */

const DEFAULT_INTERVAL_MS = 60_000;
const MIN_INTERVAL_MS = 10_000;
const CHECK_TIMEOUT_MS = 5_000;
const PING_TIMEOUT_MS = 5_000;
// A loop is stale when no tick has finished within three of its intervals plus
// two minutes. The slack keeps a slow but working tick (a long chain scan, a
// slow database) from raising a false alarm.
const STALE_FACTOR = 3;
const STALE_SLACK_MS = 120_000;
const REASON_MAX = 200;

/** name -> { intervalMs, lastTickAt } for the loops of this process. */
const loops = new Map();

/**
 * Start watching a loop. Called once when the loop starts; calling it again
 * (a reconnect that restarts the loop) resets its clock.
 *
 * @param {string} name
 * @param {number} intervalMs the loop's tick interval
 * @param {number} [now]
 */
function registerLoop(name, intervalMs, now = Date.now()) {
  loops.set(String(name), { intervalMs: Number(intervalMs) || 0, lastTickAt: now });
}

/**
 * Record that a loop finished a tick. Synchronous, allocates nothing, and can
 * never throw: it is called from the finally block of every loop, including
 * the ones that move money, so it must not be able to change what they do. An
 * unregistered name is ignored.
 *
 * @param {string} name
 */
function markTick(name) {
  try {
    const loop = loops.get(name);
    if (loop !== undefined) loop.lastTickAt = Date.now();
  } catch {
    // Nothing to do: a missed mark shows as a stale loop, never as a failure.
  }
}

/** Window after which a loop with this interval counts as stale. */
function staleAfterMs(intervalMs) {
  return intervalMs * STALE_FACTOR + STALE_SLACK_MS;
}

/** Names of the registered loops with no finished tick inside their window. */
function staleLoops(now = Date.now()) {
  const out = [];
  for (const [name, loop] of loops) {
    if (now - loop.lastTickAt > staleAfterMs(loop.intervalMs)) out.push(name);
  }
  return out;
}

/** Copy of one loop's state, for tests and diagnostics. */
function loopState(name) {
  const loop = loops.get(name);
  return loop ? { ...loop } : null;
}

/** Forget every loop. Tests only. */
function resetLoops() {
  loops.clear();
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { heartbeatTimeout: true })), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function shortReason(reason) {
  return String(reason || 'unknown').replace(/\s+/g, ' ').slice(0, REASON_MAX);
}

/**
 * Decide whether this process is healthy.
 *
 * @param {{ checkClient: () => ({ ok: boolean, reason?: string } | Promise<{ ok: boolean, reason?: string }>),
 *   now?: number, timeoutMs?: number }} opts
 * @returns {Promise<{ healthy: boolean, reason: string }>}
 */
async function evaluateHealth({ checkClient, now, timeoutMs = CHECK_TIMEOUT_MS }) {
  let client;
  try {
    client = await withTimeout(Promise.resolve().then(checkClient), timeoutMs);
  } catch (err) {
    // The client's own error text is not used: it can carry a token or URL.
    return { healthy: false, reason: err && err.heartbeatTimeout ? 'client check timed out' : 'client check failed' };
  }
  if (!client || client.ok !== true) {
    return { healthy: false, reason: shortReason((client && client.reason) || 'client not connected') };
  }
  const stale = staleLoops(now === undefined ? Date.now() : now);
  if (stale.length > 0) return { healthy: false, reason: shortReason(`loop stale: ${stale.join(', ')}`) };
  return { healthy: true, reason: 'ok' };
}

/**
 * One ping. POST so a reason can ride along to the fail endpoint. Rejects on a
 * network error, a timeout or a non-2xx answer; the error carries no URL.
 */
async function defaultPing(url, body, { timeoutMs = PING_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      body: body || '',
      headers: { 'content-type': 'text/plain' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('ping not delivered');
  }
  if (res && res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
  if (!res || !res.ok) throw new Error('ping rejected');
}

/** The service's fail endpoint for a check URL: the same path plus /fail. */
function failUrlFor(url) {
  const u = new URL(url);
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/fail`;
  return u.toString();
}

/** A usable check URL, or null. Only https is accepted. */
function parseCheckUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function intervalFrom(env, log, service) {
  const raw = String(env.HEARTBEAT_INTERVAL_MS ?? '').trim();
  if (!raw) return DEFAULT_INTERVAL_MS;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= MIN_INTERVAL_MS) return n;
  log.warn(`[heartbeat] ${service}: HEARTBEAT_INTERVAL_MS must be a whole number of at least ${MIN_INTERVAL_MS}; using ${DEFAULT_INTERVAL_MS}.`);
  return DEFAULT_INTERVAL_MS;
}

/**
 * Start pinging. Returns null when the URL is missing or unusable (one warning,
 * and the bot carries on), otherwise { beat, stop }.
 *
 * @param {{
 *   service: string,
 *   envName: string,
 *   checkClient: Function,
 *   env?: Record<string, string | undefined>,
 *   ping?: (url: string, body: string) => Promise<void>,
 *   report?: (message: string) => void,
 *   log?: { log: Function, warn: Function },
 * }} opts
 */
function startHeartbeat({ service, envName, checkClient, env = process.env, ping = defaultPing, report = () => {}, log = console }) {
  const raw = env[envName];
  const url = parseCheckUrl(raw);
  if (!url) {
    // The value itself is never printed, only whether it was there.
    const why = String(raw || '').trim() ? 'is not a valid https URL' : 'is not set';
    log.warn(`[heartbeat] ${service}: ${envName} ${why}, heartbeat disabled.`);
    return null;
  }
  const failUrl = failUrlFor(url);
  const intervalMs = intervalFrom(env, log, service);

  let running = false;
  let lastReason = null;
  let pingFailing = false;

  async function send(target, body) {
    try {
      await ping(target, body);
      if (pingFailing) log.log(`[heartbeat] ${service}: pings delivered again.`);
      pingFailing = false;
    } catch {
      // The error is not logged: a fetch error can quote the URL.
      if (!pingFailing) log.warn(`[heartbeat] ${service}: ping not delivered, retrying next interval.`);
      pingFailing = true;
    }
  }

  async function beat() {
    if (running) return;
    running = true;
    try {
      const health = await evaluateHealth({ checkClient });
      if (health.healthy) {
        if (lastReason !== null) log.log(`[heartbeat] ${service}: healthy again.`);
        lastReason = null;
        await send(url, '');
      } else {
        // One line per new reason, not one per interval.
        if (health.reason !== lastReason) {
          log.warn(`[heartbeat] ${service} unhealthy: ${health.reason}`);
          try {
            report(`heartbeat ${service} unhealthy: ${health.reason}`);
          } catch {
            // Reporting must never be the reason a heartbeat fails.
          }
        }
        lastReason = health.reason;
        await send(failUrl, health.reason);
      }
    } catch {
      // Nothing escapes a beat into the bot.
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void beat(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  log.log(`[heartbeat] ${service}: pinging every ${Math.round(intervalMs / 1000)}s while healthy.`);
  return { beat, stop: () => clearInterval(timer), intervalMs };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  CHECK_TIMEOUT_MS,
  PING_TIMEOUT_MS,
  registerLoop,
  markTick,
  staleAfterMs,
  staleLoops,
  loopState,
  resetLoops,
  evaluateHealth,
  defaultPing,
  failUrlFor,
  parseCheckUrl,
  startHeartbeat,
};

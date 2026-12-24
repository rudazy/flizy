/**
 * Idle backoff for a timer loop.
 *
 * The loop keeps its setInterval at the fast interval. Each firing asks due()
 * first and returns at once when the loop is resting, so a resting loop costs
 * no database request. After a pass that found work the loop runs again on
 * the next firing; after one that found nothing it waits twice as many
 * firings as the time before, up to capMs. A pass that threw reports nothing,
 * so the next firing runs, as it did before backoff existed.
 *
 * wake() makes the next firing run: a Realtime change (lib/realtimeWake.js)
 * or a message queued in this process calls it when work has just arrived.
 * Paces are kept by loop name so index.js can wake a loop it did not build.
 *
 * Nothing here touches what a pass does: every query, claim and lock in the
 * loop is the same; only how often it runs changes.
 */

const paces = new Map();

/**
 * @param {string} name loop name, the same as its heartbeat name
 * @param {{ fastMs: number, capMs: number }} opts
 */
function createPace(name, { fastMs, capMs }) {
  if (!Number.isFinite(fastMs) || fastMs <= 0) throw new Error(`pace ${name}: fastMs must be positive`);
  if (!Number.isFinite(capMs) || capMs < fastMs) throw new Error(`pace ${name}: capMs must be at least fastMs`);
  const maxSpan = Math.max(1, Math.floor(capMs / fastMs));
  // span: firings from one pass to the next. skip: firings left to rest.
  let span = 1;
  let skip = 0;
  const pace = {
    name,
    fastMs,
    capMs,
    /** True when this firing should run a pass. */
    due() {
      if (skip > 0) {
        skip -= 1;
        return false;
      }
      return true;
    },
    /** Record how the pass went: busy keeps the loop fast, idle doubles the rest. */
    done(busy) {
      span = busy ? 1 : Math.min(maxSpan, span * 2);
      skip = span - 1;
    },
    /** Run on the next firing, and stay fast until a pass finds nothing. */
    wake() {
      span = 1;
      skip = 0;
    },
    /** For tests and logs. */
    state() {
      return { span, skip, waitMs: span * fastMs };
    },
  };
  paces.set(name, pace);
  return pace;
}

/** Wake the loop with this name, if one was started in this process. */
function wake(name) {
  const pace = paces.get(name);
  if (!pace) return false;
  pace.wake();
  return true;
}

module.exports = { createPace, wake };

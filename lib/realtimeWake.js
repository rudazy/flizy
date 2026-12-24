/**
 * Wake a loop when a table changes, through Supabase Realtime.
 *
 * Three tables are in the supabase_realtime publication for this
 * (supabase/migrations/20261224120000_realtime_wake_tables.sql):
 * notifications, custody_approvals and api_transactions. A change event only
 * calls onChange, which wakes a loop (lib/pace.js) or runs it now; nothing in
 * the event is read, so every claim and compare-and-set stays in the loop's
 * own queries. When the subscription fails or drops, the loop's own slow poll
 * still finds the work, only later; the client rejoins by itself.
 *
 * The bots use the service key. All three tables have RLS on with no
 * policies, so no browser key receives these events.
 */

/**
 * @param {{
 *   supabase: object,
 *   name: string,
 *   table: string,
 *   event: 'INSERT'|'UPDATE'|'*',
 *   filter?: string,
 *   onChange: () => void,
 *   log?: { info: Function, warn: Function },
 * }} opts
 * @returns {() => void} stop function
 */
function wakeOnChange({ supabase, name, table, event, filter, onChange, log = console }) {
  // A client without Realtime (a test double, an older client) keeps polling only.
  if (!supabase || typeof supabase.channel !== 'function') return () => {};
  let last = null;
  let channel;
  try {
    channel = supabase
      .channel(`wake-${name}`)
      .on('postgres_changes', { event, schema: 'public', table, ...(filter ? { filter } : {}) }, () => {
        try {
          onChange();
        } catch {
          // A wake must never throw into the Realtime client.
        }
      })
      .subscribe((status) => {
        // One line per change of state, not per retry of the same one.
        if (status === last) return;
        last = status;
        if (status === 'SUBSCRIBED') log.info(`[wake] ${name}: live on ${table} changes`);
        else log.warn(`[wake] ${name}: ${status}; polling carries on until it reconnects`);
      });
  } catch (err) {
    log.warn(`[wake] ${name}: not subscribed (${String(err && err.message ? err.message : err).slice(0, 120)}); polling only`);
    return () => {};
  }
  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {
      // Already gone.
    }
  };
}

module.exports = { wakeOnChange };

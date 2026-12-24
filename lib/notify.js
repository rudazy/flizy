/**
 * Cross-channel outbound notifications.
 *
 * An account can be reached on every channel it has linked. A client process
 * registers the channels it can deliver on; anything else is queued in the
 * notifications outbox and drained by the process that owns that channel.
 *
 * Telegram delivery is a stateless HTTPS call, so the Telegram sender can be
 * registered in any process. WhatsApp needs the live web session, so only the
 * WhatsApp process registers it.
 */

const { getSupabase } = require('./supabase');
const { publicErrorMessage, displaySafeLabel } = require('./sanitize');
const { symbolLabel } = require('./listedTokens');
const {
  normalizeChannel,
  assertChannel,
  isDeliverableChannel,
  listIdentitiesForAccount,
  findAccountIdByPhone,
} = require('./identity');
const { renderCommands } = require('./commands/render');
const { NEEDS_BOT_USE } = require('./channelKey');
const { registerLoop, markTick } = require('./heartbeat');
const { createPace } = require('./pace');
const { wakeOnChange } = require('./realtimeWake');

/** Longest rest between outbox reads while nothing is queued (lib/pace.js). */
const OUTBOX_IDLE_CAP_MS = 60_000;

/** @type {Map<string, (externalId: string, body: string) => Promise<any>>} */
const senders = new Map();

/**
 * @param {string} channel
 * @param {(externalId: string, body: string) => Promise<any>} sendFn
 */
function registerChannelSender(channel, sendFn) {
  // Startup wiring done by our own client processes. An unknown channel here is
  // a bug that would park the sender under a key nothing ever looks up, so it
  // fails at boot rather than going quietly undeliverable at runtime.
  senders.set(assertChannel(channel, 'registerChannelSender'), sendFn);
}

function canSendDirect(channel) {
  return senders.has(normalizeChannel(channel));
}

async function enqueue({ accountId, channel, externalId, body }) {
  const supabase = getSupabase();
  const { error } = await supabase.from('notifications').insert({
    account_id: accountId || null,
    channel: assertChannel(channel, 'notify.enqueue'),
    external_id: String(externalId),
    body: String(body),
  });
  if (error) throw new Error(error.message);
}

/**
 * Whether a deliverable identity may be messaged. On a channel in
 * NEEDS_BOT_USE (Discord), only when its owner has used the bot there, which
 * leaves a chat session row (lib/session.js). A read that fails counts as no.
 */
async function reachable(accountId, channel, externalId) {
  if (!NEEDS_BOT_USE.has(channel)) return true;
  const { data, error } = await getSupabase()
    .from('sessions')
    .select('id')
    .eq('account_id', accountId)
    .eq('channel', channel)
    .eq('external_id', String(externalId))
    .limit(1);
  if (error) {
    console.warn(`[notify] ${channel} reachability unreadable:`, error.message);
    return false;
  }
  return Boolean(data && data.length);
}

/**
 * Deliver to one identity: inline when this process owns the channel, queued
 * otherwise. Never throws — a notification must not break the action that
 * triggered it. A sender that fails with err.permanent (the platform will never
 * accept a message for this person, such as a Discord user who cannot be
 * messaged) is not queued: retrying cannot help.
 *
 * @returns {Promise<'sent'|'queued'|'failed'>}
 */
async function deliver({ accountId, channel, externalId, body }) {
  const ch = normalizeChannel(channel);
  // Refuse rather than fall back to a default channel. External ids are numeric
  // on every channel, so delivering an unknown channel's id as WhatsApp could
  // put one person's notification in another person's chat.
  if (!ch) {
    console.warn(`[notify] unknown channel ${JSON.stringify(String(channel || ''))}, not delivered`);
    return 'failed';
  }
  const sender = senders.get(ch);

  // One body is composed for the account and fans out to every channel it
  // has linked, so command wording can only be resolved here. Rendered
  // before the enqueue too, so a queued message is already correct for the
  // channel that will drain it.
  const text = renderCommands(body, ch);

  if (sender) {
    try {
      await sender(String(externalId), text);
      return 'sent';
    } catch (err) {
      console.warn(`[notify] direct ${ch} failed:`, publicErrorMessage(err));
      if (err && err.permanent) return 'failed';
    }
  }

  try {
    await enqueue({ accountId, channel: ch, externalId, body: text });
    return 'queued';
  } catch (err) {
    console.warn(`[notify] queue ${ch} failed:`, publicErrorMessage(err));
    return 'failed';
  }
}

/**
 * Notify an account on every channel it has linked.
 *
 * @param {string} accountId
 * @param {string} body
 * @param {{ skip?: Array<{ channel: string, externalId: string }> }} [opts]
 * @returns {Promise<{ delivered: number, queued: number }>}
 */
async function notifyAccount(accountId, body, opts = {}) {
  const result = { delivered: 0, queued: 0 };
  if (!accountId || !body) return result;

  let identities = [];
  try {
    identities = await listIdentitiesForAccount(accountId);
  } catch (err) {
    console.warn('[notify] identity list failed:', publicErrorMessage(err));
    return result;
  }

  // Unknown channels are dropped from the skip list rather than keyed as null,
  // which would make two different unknown channels compare equal and silently
  // suppress a notification that should have gone out.
  const skip = (opts.skip || [])
    .filter((s) => normalizeChannel(s.channel))
    .map((s) => `${normalizeChannel(s.channel)}:${String(s.externalId)}`);

  for (const identity of identities) {
    const ch = normalizeChannel(identity.channel);
    if (!ch) {
      console.warn(
        `[notify] account ${accountId} has an identity on unknown channel ${JSON.stringify(String(identity.channel || ''))}, skipped`
      );
      continue;
    }
    const key = `${ch}:${identity.external_id}`;
    if (skip.includes(key)) continue;

    // A linked X or GitHub identity is not a place a message can go: no
    // process registers a sender or drains the outbox for those. Queueing one
    // wrote a row that sat pending for ever, and told the caller it had
    // notified somebody it had not. A Discord identity is reachable only once
    // its owner has used the bot (reachable, above).
    if (!isDeliverableChannel(ch)) continue;
    if (!(await reachable(accountId, ch, identity.external_id))) continue;

    const outcome = await deliver({
      accountId,
      channel: ch,
      externalId: identity.external_id,
      body,
    });
    if (outcome === 'sent') result.delivered += 1;
    if (outcome === 'queued') result.queued += 1;
  }

  return result;
}

/**
 * Notify whoever owns this phone, if it belongs to a Flizy account.
 * Unknown numbers are never cold-messaged: the caller shares a claim link instead.
 *
 * @param {string} phone
 * @param {string} body
 * @param {{ skip?: Array<{ channel: string, externalId: string }> }} [opts]
 * @returns {Promise<{ known: boolean, accountId: string|null, delivered: number, queued: number }>}
 */
async function notifyPhone(phone, body, opts = {}) {
  let accountId = null;
  try {
    accountId = await findAccountIdByPhone(phone);
  } catch (err) {
    console.warn('[notify] phone lookup failed:', publicErrorMessage(err));
  }
  if (!accountId) {
    return { known: false, accountId: null, delivered: 0, queued: 0 };
  }
  const res = await notifyAccount(accountId, body, opts);
  return { known: true, accountId, ...res };
}

/**
 * Drain queued messages for the channel this process owns.
 * @param {string} channel
 * @param {number} [limit]
 */
async function drainOutbox(channel, limit = 20) {
  const ch = normalizeChannel(channel);
  const sender = senders.get(ch);
  if (!sender) return { sent: 0, failed: 0 };

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('notifications')
    .select('id, external_id, body, attempts')
    .eq('channel', ch)
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) {
    console.warn('[notify] outbox read failed:', error.message);
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;
  const rows = data || [];
  if (rows.length) {
    console.log(`[notify] draining ${rows.length} pending ${ch} notification(s)`);
  }

  for (const row of rows) {
    try {
      await sender(row.external_id, row.body);
      await supabase
        .from('notifications')
        .update({ status: 'sent', sent_at: new Date().toISOString() })
        .eq('id', row.id);
      sent += 1;
    } catch (err) {
      const attempts = Number(row.attempts || 0) + 1;
      const reason = publicErrorMessage(err);
      await supabase
        .from('notifications')
        .update({
          attempts,
          error: reason,
          // Give up after 5 tries so a dead chat cannot loop forever, and at
          // once when the platform says it never will deliver.
          status: attempts >= 5 || (err && err.permanent) ? 'failed' : 'pending',
        })
        .eq('id', row.id);
      failed += 1;
      console.warn(
        `[notify] outbox ${ch} id=${row.id} attempt=${attempts}: ${reason}`
      );
    }
  }

  return { sent, failed };
}

/**
 * Drain the outbox for this process's channel.
 *
 * A row inserted for this channel wakes the drain at once through Realtime,
 * so a message queued by the site or another bot goes out as fast as before.
 * The poll is the safety net for a missed event and for retries: every
 * intervalMs while rows were found, resting up to OUTBOX_IDLE_CAP_MS while
 * the outbox stays empty.
 * @param {string} channel
 * @param {number} [intervalMs]
 * @returns {() => void} stop function
 */
function startOutboxDrain(channel, intervalMs = 15000) {
  const name = `outbox-${channel}`;
  const pace = createPace(name, { fastMs: intervalMs, capMs: Math.max(OUTBOX_IDLE_CAP_MS, intervalMs) });
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const { sent, failed } = await drainOutbox(channel);
      pace.done(sent + failed > 0);
    } catch (err) {
      console.warn('[notify] drain failed:', publicErrorMessage(err));
    } finally {
      running = false;
      markTick(name);
    }
  };
  const timer = setInterval(() => {
    if (!running && pace.due()) void run();
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  registerLoop(name, pace.capMs);
  let stopWake = () => {};
  try {
    stopWake = wakeOnChange({
      supabase: getSupabase(),
      name,
      table: 'notifications',
      event: 'INSERT',
      filter: `channel=eq.${normalizeChannel(channel)}`,
      onChange: () => {
        pace.wake();
        void run();
      },
    });
  } catch (err) {
    console.warn(`[notify] ${name}: no Realtime wake (${publicErrorMessage(err)}); polling only`);
  }
  return () => {
    clearInterval(timer);
    stopWake();
  };
}

/**
 * Body the recipient reads when a direct payment lands.
 *
 * Until this existed, being paid was silent: transfers are written by the
 * sender and keyed to the sender, so the money simply appeared in a balance
 * with nothing anywhere saying where it came from or what it was for.
 *
 * Both the payer label and the note came from another person, so both go
 * through displaySafeLabel -- a newline in either would forge extra lines of
 * what reads as a Flizy message.
 */
function formatReceivedNotice(p) {
  const lines = [
    `You received ${p.amountEth} ${symbolLabel(p.asset || 'ETH')} from ${displaySafeLabel(p.fromLabel || 'someone')}.`,
  ];
  if (p.note) lines.push(`For: ${displaySafeLabel(p.note)}`);
  lines.push('', 'It is in your Flizy wallet: {{cmd:balance}}');
  return lines.join('\n');
}

module.exports = {
  reachable,
  formatReceivedNotice,
  registerChannelSender,
  canSendDirect,
  notifyAccount,
  notifyPhone,
  deliver,
  drainOutbox,
  startOutboxDrain,
};

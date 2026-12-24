/**
 * Merchant referrals (Merchant Mode): which referred businesses qualify, and
 * the record that grants their referrer extra free monthly volume.
 *
 * A business qualifies once, when all of these hold:
 *   - it joined through another account's invite link (invite_attributions,
 *     set once at signup), and that invite passed the counting gate
 *     (counted_at, lib/invite.js), not blocked;
 *   - Merchant Mode is on (accounts.is_business);
 *   - at least MERCHANT_REFERRAL_MIN_PAID_REQUESTS (10) of its requests are
 *     paid and verified (api_transactions source 'merchant', state
 *     'confirmed'), on the chain this process runs on, each paid only by
 *     eligible payers;
 *   - those come from at least MERCHANT_REFERRAL_MIN_PAYERS (5) distinct payer
 *     groups.
 *
 * An eligible payer is a Flizy account (the paying wallet is its wallet) that
 * is not the business or its referrer, has a phone on file, and shares no
 * phone with the business or the referrer. Payers who share a phone are linked
 * and form one group. A payment from an outside wallet does not count: nothing
 * can show it is not the business's own.
 *
 * A payer counts towards one business per referrer, ever, and towards one
 * business overall within MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS (90): a payer
 * whose phone already counted for a qualified business of the same referrer,
 * or for any qualified business within the cooldown, is left out. So one
 * referrer cannot reuse the same payers across several shell businesses. The
 * payers that counted are kept as HMAC-SHA256 of their phone under
 * MERCHANT_REFERRAL_HMAC_KEY (merchant_referral_payers), written in the same
 * statement as the referral (record_merchant_referral). A plain hash of a
 * phone number can be reversed by trying every number; the keyed one cannot
 * without the key. Changing the key makes earlier payers unrecognisable, so
 * it is set once and kept.
 *
 * Qualifying writes one merchant_referrals row (once, ever, per business) with
 * the counts and the reward fixed then: MERCHANT_REFERRAL_ALLOWANCE_USD extra
 * free volume a month for the referrer, for MERCHANT_REFERRAL_MONTHS calendar
 * months (UTC) from the month it qualified. The site adds the referrer's
 * active grants to its monthly free volume, up to
 * MERCHANT_REFERRAL_ALLOWANCE_CAP_USD (web/lib/merchantPricing.ts). This is
 * apart from fee rewards (lib/rewards.js): each is recorded on its own.
 *
 * Runs in the bot on a timer (index.js), a bounded batch at a time. It needs
 * MERCHANT_REFERRAL_HMAC_KEY (VPS only); without it the worker does not run.
 * Every other setting is optional; with the default allowance of 0,
 * businesses still qualify and are recorded, and no referrer's free volume
 * changes.
 */

const crypto = require('crypto');
const { collectCountablePhones } = require('./invite');
const { publicErrorMessage } = require('./sanitize');
const { getDefaultChain } = require('./chains');
const { registerLoop, markTick } = require('./heartbeat');
const { createPace } = require('./pace');
const { walletKey } = require('./walletKey');

const TICK_MS = 5 * 60_000;
/** Longest rest between passes while nothing qualifies (lib/pace.js). */
const IDLE_CAP_MS = 30 * 60_000;
const BUSINESS_PAGE = 500;
const REQUESTS_MAX = 2000;
const MICRO_PER_USD = 1_000_000n;
// Ids per in() filter: a long list would not fit in the request URL.
const IN_CHUNK = 200;
const DAY_MS = 86_400_000;
const HMAC_KEY_MIN = 32;

/** The rows query(chunk) returns for each chunk of ids, together. Throws on a read error. */
async function readIn(ids, query) {
  const out = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await query(ids.slice(i, i + IN_CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data || []));
  }
  return out;
}

function wholeSetting(env, key, fallback, max) {
  const raw = String(env[key] ?? '').trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new Error(`${key} must be a whole number from 1 to ${max}`);
  return Number(raw);
}

function usdSetting(env, key) {
  const raw = String(env[key] ?? '').trim();
  if (!raw) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) throw new Error(`${key} must be a dollar amount`);
  const [w, f = ''] = raw.split('.');
  return BigInt(w) * MICRO_PER_USD + BigInt((f + '000000').slice(0, 6));
}

/** MERCHANT_REFERRAL_HMAC_KEY, or null when unset. A key too short to be one throws. */
function hmacKeySetting(env) {
  const raw = String(env.MERCHANT_REFERRAL_HMAC_KEY ?? '').trim();
  if (!raw) return null;
  if (raw.length < HMAC_KEY_MIN) throw new Error(`MERCHANT_REFERRAL_HMAC_KEY must be at least ${HMAC_KEY_MIN} characters`);
  return raw;
}

/** The referral settings. A malformed one throws. */
function referralConfig(env = process.env) {
  return Object.freeze({
    minPaidRequests: wholeSetting(env, 'MERCHANT_REFERRAL_MIN_PAID_REQUESTS', 10, 1000),
    minPayers: wholeSetting(env, 'MERCHANT_REFERRAL_MIN_PAYERS', 5, 1000),
    allowanceMicro: usdSetting(env, 'MERCHANT_REFERRAL_ALLOWANCE_USD') ?? 0n,
    months: wholeSetting(env, 'MERCHANT_REFERRAL_MONTHS', 12, 120),
    payerCooldownDays: wholeSetting(env, 'MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS', 90, 3650),
    // null when unset: the worker then does not run (startMerchantReferralWorker).
    payerHmacKey: hmacKeySetting(env),
    // Requests on this chain only, and the record says which: testnet and
    // mainnet are never mixed in one qualification.
    chainId: getDefaultChain().chainId,
  });
}

/** The first day of the month of `at` (UTC), and the first day `months` later, as YYYY-MM-DD. */
function rewardWindow(at, months) {
  const d = new Date(at);
  const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const until = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  return { from: from.toISOString().slice(0, 10), until: until.toISOString().slice(0, 10) };
}

/** Countable phones per account. Throws on a read error. */
async function phonesOf(supabase, accountIds) {
  const out = new Map(accountIds.map((id) => [String(id), []]));
  if (!accountIds.length) return out;
  const data = await readIn(accountIds.map(String), (chunk) =>
    supabase.from('channel_identities').select('account_id, channel, external_id, phone_e164').in('account_id', chunk)
  );
  const rows = new Map();
  for (const r of data) {
    const id = String(r.account_id);
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id).push(r);
  }
  for (const id of out.keys()) out.set(id, collectCountablePhones(rows.get(id) || []));
  return out;
}

/** The Flizy account each paying wallet belongs to, or null. Throws on a read error. */
async function accountsOfWallets(supabase, wallets) {
  const out = new Map();
  for (const w of wallets) {
    const walletLc = walletKey(w);
    if (!walletLc || !/^0x[0-9a-f]{40}$/.test(w)) {
      out.set(w, null);
      continue;
    }
    const { data, error } = await supabase.from('accounts').select('id').eq('agent_wallet_lc', walletLc).limit(2);
    if (error) throw new Error(error.message);
    // Two accounts on one wallet cannot be told apart: neither counts.
    out.set(w, data && data.length === 1 ? String(data[0].id) : null);
  }
  return out;
}

/** A payer's phone as stored for reuse checks: HMAC-SHA256 of the E.164 number under the key, hex. */
function payerKey(phone, key) {
  return crypto.createHmac('sha256', key).update(String(phone)).digest('hex');
}

/**
 * Payer keys already used up for this referrer: counted for one of its
 * businesses, ever, or for any business since the cooldown began. Throws on a
 * read error.
 * @returns {Promise<Set<string>>}
 */
async function usedPayerKeys(supabase, keys, referrerId, cfg, now) {
  const since = now - cfg.payerCooldownDays * DAY_MS;
  const rows = await readIn(keys, (chunk) =>
    supabase.from('merchant_referral_payers').select('payer_key, referrer_account_id, qualified_at').in('payer_key', chunk)
  );
  const used = new Set();
  for (const r of rows) {
    if (String(r.referrer_account_id) === String(referrerId) || Date.parse(r.qualified_at) >= since) used.add(String(r.payer_key));
  }
  return used;
}

/**
 * Whether one business qualifies, its counts, and the payers that counted.
 * Reads only; throws on a read error, so a business is never recorded on a
 * partial read.
 * @returns {Promise<{ qualifies: boolean, paidRequests: number, distinctPayers: number, payers: Array<{ payer_account_id: string, payer_key: string }> }>}
 */
async function assessMerchant(supabase, { merchantId, referrerId }, cfg, now = Date.now()) {
  const none = { qualifies: false, paidRequests: 0, distinctPayers: 0, payers: [] };
  const { data: platform, error: pErr } = await supabase.from('api_platforms').select('id').eq('account_id', merchantId).maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!platform) return none;
  const { data: txs, error: tErr } = await supabase
    .from('api_transactions')
    .select('id')
    .eq('platform_id', platform.id)
    .eq('source', 'merchant')
    .eq('state', 'confirmed')
    .eq('chain_id', cfg.chainId)
    .limit(REQUESTS_MAX);
  if (tErr) throw new Error(tErr.message);
  const txIds = (txs || []).map((t) => String(t.id));
  if (txIds.length < cfg.minPaidRequests) return { ...none, paidRequests: txIds.length };

  const receipts = await readIn(txIds, (chunk) => supabase.from('api_payment_receipts').select('transaction_id, payer').in('transaction_id', chunk));
  const payersOf = new Map();
  for (const r of receipts) {
    const id = String(r.transaction_id);
    if (!payersOf.has(id)) payersOf.set(id, new Set());
    payersOf.get(id).add(String(r.payer || '').toLowerCase());
  }
  const wallets = [...new Set(receipts.map((r) => String(r.payer || '').toLowerCase()))];
  const accountOf = await accountsOfWallets(supabase, wallets);
  const payerAccounts = [...new Set([...accountOf.values()].filter(Boolean))];
  const phones = await phonesOf(supabase, [...new Set([...payerAccounts, String(merchantId), String(referrerId)])]);

  // Phones of the business and its referrer: a payer sharing one is theirs.
  const insiders = new Set([...(phones.get(String(merchantId)) || []), ...(phones.get(String(referrerId)) || [])]);
  // Payers already used up for this referrer (see above), by any of their phones.
  const keyOf = (p) => payerKey(p, cfg.payerHmacKey);
  const candidateKeys = [...new Set(payerAccounts.flatMap((id) => (phones.get(id) || []).map(keyOf)))];
  const used = await usedPayerKeys(supabase, candidateKeys, referrerId, cfg, now);
  const eligible = new Set();
  for (const id of payerAccounts) {
    if (id === String(merchantId) || id === String(referrerId)) continue;
    const own = phones.get(id) || [];
    if (!own.length || own.some((p) => insiders.has(p))) continue;
    if (own.some((p) => used.has(keyOf(p)))) continue;
    eligible.add(id);
  }

  // Payer groups: accounts that share a phone are one group (union-find).
  const parent = new Map([...eligible].map((id) => [id, id]));
  const find = (id) => {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  };
  const byPhone = new Map();
  for (const id of eligible) {
    for (const p of phones.get(id) || []) {
      if (byPhone.has(p)) parent.set(find(id), find(byPhone.get(p)));
      else byPhone.set(p, id);
    }
  }

  let paidRequests = 0;
  const groups = new Set();
  const counted = new Set();
  for (const id of txIds) {
    const payers = [...(payersOf.get(id) || [])];
    const owners = payers.map((w) => accountOf.get(w) || null);
    // Counts only when every payment on it came from an eligible payer.
    if (!owners.length || owners.some((a) => !a || !eligible.has(a))) continue;
    paidRequests += 1;
    for (const a of owners) {
      groups.add(find(a));
      counted.add(a);
    }
  }
  const payers = [...counted].flatMap((id) => (phones.get(id) || []).map((p) => ({ payer_account_id: id, payer_key: keyOf(p) })));
  return { qualifies: paidRequests >= cfg.minPaidRequests && groups.size >= cfg.minPayers, paidRequests, distinctPayers: groups.size, payers };
}

/**
 * Referred businesses not yet recorded: Merchant Mode on, joined through an
 * invite that was counted and not blocked. Throws on a read error.
 * @returns {Promise<Array<{ merchantId: string, referrerId: string }>>}
 */
async function candidates(supabase) {
  const out = [];
  for (let page = 0; ; page += 1) {
    const { data: shops, error } = await supabase
      .from('accounts')
      .select('id')
      .eq('is_business', true)
      .order('id', { ascending: true })
      .range(page * BUSINESS_PAGE, (page + 1) * BUSINESS_PAGE - 1);
    if (error) throw new Error(error.message);
    const ids = (shops || []).map((s) => String(s.id));
    if (ids.length) {
      const attrs = await readIn(ids, (chunk) =>
        supabase
          .from('invite_attributions')
          .select('invitee_account_id, inviter_account_id, counted_at, count_blocked_reason')
          .in('invitee_account_id', chunk)
      );
      const counted = attrs.filter((a) => a.counted_at && !a.count_blocked_reason && a.inviter_account_id && a.inviter_account_id !== a.invitee_account_id);
      if (counted.length) {
        const done = await readIn(
          counted.map((a) => String(a.invitee_account_id)),
          (chunk) => supabase.from('merchant_referrals').select('merchant_account_id').in('merchant_account_id', chunk)
        );
        const recorded = new Set(done.map((d) => String(d.merchant_account_id)));
        for (const a of counted) {
          if (!recorded.has(String(a.invitee_account_id))) out.push({ merchantId: String(a.invitee_account_id), referrerId: String(a.inviter_account_id) });
        }
      }
    }
    if (ids.length < BUSINESS_PAGE) return out;
  }
}

/**
 * One run: assess every candidate and record the ones that qualify. A
 * business whose assessment or record fails is left for the next run.
 * @returns {Promise<{ qualified: number, waiting: number, failed: number }>}
 */
async function qualifyMerchantReferrals({ supabase, cfg = referralConfig(), now = Date.now(), log = console }) {
  if (!cfg.payerHmacKey) throw new Error('MERCHANT_REFERRAL_HMAC_KEY is not set');
  const counts = { qualified: 0, waiting: 0, failed: 0 };
  for (const c of await candidates(supabase)) {
    try {
      const a = await assessMerchant(supabase, c, cfg, now);
      if (!a.qualifies) {
        counts.waiting += 1;
        continue;
      }
      const win = rewardWindow(now, cfg.months);
      // Once, ever, with the payers that counted, in one statement: a second
      // run, or a second process, writes nothing.
      const { data, error } = await supabase.rpc('record_merchant_referral', {
        p_referral: {
          merchant_account_id: c.merchantId,
          referrer_account_id: c.referrerId,
          qualified_at: new Date(now).toISOString(),
          paid_requests: a.paidRequests,
          distinct_payers: a.distinctPayers,
          allowance_usd_micro: cfg.allowanceMicro.toString(),
          reward_from: win.from,
          reward_until: win.until,
          chain_id: cfg.chainId,
        },
        p_payers: a.payers,
      });
      if (error) throw new Error(error.message);
      if (data === true) counts.qualified += 1;
    } catch (err) {
      counts.failed += 1;
      log.error('[merchant-referral] assess failed:', publicErrorMessage(err));
    }
  }
  return counts;
}

/**
 * Run on a timer from the bot. Throws at start on a malformed setting. Without
 * MERCHANT_REFERRAL_HMAC_KEY it says so once and returns null, running nothing.
 */
function startMerchantReferralWorker({ supabase, env = process.env, log = console }) {
  const cfg = referralConfig(env);
  if (!cfg.payerHmacKey) {
    log.warn('[merchant-referral] MERCHANT_REFERRAL_HMAC_KEY is not set, so merchant referrals are not qualified.');
    return null;
  }
  const pace = createPace('merchant-referrals', { fastMs: TICK_MS, capMs: IDLE_CAP_MS });
  let running = false;
  const tick = async () => {
    if (running || !pace.due()) return;
    running = true;
    try {
      const counts = await qualifyMerchantReferrals({ supabase, cfg });
      pace.done(counts.qualified > 0 || counts.failed > 0);
      if (counts.qualified || counts.failed) console.log('[merchant-referral]', counts);
    } catch (err) {
      console.error('[merchant-referral] tick:', publicErrorMessage(err));
    } finally {
      running = false;
      markTick('merchant-referrals');
    }
  };
  const timer = setInterval(tick, TICK_MS);
  if (timer.unref) timer.unref();
  registerLoop('merchant-referrals', IDLE_CAP_MS);
  return timer;
}

module.exports = {
  referralConfig,
  rewardWindow,
  assessMerchant,
  qualifyMerchantReferrals,
  startMerchantReferralWorker,
};

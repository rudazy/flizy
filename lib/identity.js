/**
 * Account identity across chat channels + site link codes.
 *
 * An identity is (channel, external_id) -> account:
 *   whatsapp -> observed WhatsApp sender id (often a LID, not a phone)
 *   telegram -> numeric Telegram user id
 *
 * One account can hold one identity on each channel. WhatsApp and Telegram
 * can both be linked, and a second one of either is refused until the one
 * already there is unlinked.
 * One phone maps to exactly one account, across every channel. That rule is
 * checked here for a clear message and enforced again by a database trigger.
 *
 * Phone stays separate from identity: it is only the join key for claims and
 * payment requests, and it is only ever accepted from a verified source
 * (WhatsApp contact metadata, Telegram contact share). Never from typed text.
 */

const { getSupabase } = require('./supabase');
const { config } = require('./config');
const { normalizePhoneNumber, isPlausiblePhone } = require('./phone');
const {
  CHANNELS,
  normalizeChannel,
  isKnownChannel,
  assertChannel,
  isDeliverableChannel,
  normalizeExternalId,
  identityTransferKey,
} = require('./channelKey');
const { generateLinkCode } = require('./linkCode');
const {
  linkLockState,
  recordFailedLinkAttempt,
  clearLinkAttempts,
} = require('./linkAttempts');
const { bindChannelIdentity, REBIND_POLICY, BindError } = require('./channelBind');
const { closureOf, isMissingClosureColumn } = require('./accountClosure');

const IDENTITY_SELECT = 'id, account_id, channel, external_id, phone_e164, accounts(*)';

/** Postgres SQLSTATE raised by the one-phone-one-account trigger. */
const PHONE_CONFLICT_CODE = 'FZ001';

/** @deprecated Use normalizeExternalId. Kept for existing WhatsApp call sites. */
function normalizeSenderId(raw) {
  return normalizeExternalId(raw);
}


function shapeIdentity(row) {
  if (!row) return null;
  return {
    identity: {
      id: row.id,
      channel: row.channel,
      external_id: row.external_id,
      phone_e164: row.phone_e164,
      account_id: row.account_id,
      // Legacy aliases so older call sites keep reading the same values
      wa_sender_id: row.external_id,
      wa_phone_e164: row.phone_e164,
    },
    account: row.accounts,
  };
}

/**
 * Load account by (channel, external id).
 * @param {string} channel
 * @param {string} externalId
 */
async function getAccountByIdentity(channel, externalId) {
  const supabase = getSupabase();
  const ch = assertChannel(channel, 'getAccountByIdentity');
  const id = normalizeExternalId(externalId);
  if (!id) return null;

  const { data, error } = await supabase
    .from('channel_identities')
    .select(IDENTITY_SELECT)
    .eq('channel', ch)
    .eq('external_id', id)
    .maybeSingle();

  if (error) throw new Error(`identity lookup failed: ${error.message}`);
  return shapeIdentity(data);
}

/** @param {string} waSenderId */
async function getAccountByWaSender(waSenderId) {
  return getAccountByIdentity(CHANNELS.WHATSAPP, waSenderId);
}

/**
 * Every identity bound to an account (used for cross-channel notifications).
 * @param {string} accountId
 * @returns {Promise<Array<{ channel: string, external_id: string, phone_e164: string|null }>>}
 */
async function listIdentitiesForAccount(accountId) {
  if (!accountId) return [];
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('channel_identities')
    .select('channel, external_id, phone_e164, display_handle')
    .eq('account_id', accountId);
  if (error) throw new Error(`identity list failed: ${error.message}`);
  return data || [];
}

/**
 * Which account owns this phone, if any. The claim/notify join key.
 * @param {string} phoneRaw
 * @returns {Promise<string|null>} account id
 */
async function findAccountIdByPhone(phoneRaw) {
  const phone = normalizePhoneNumber(phoneRaw);
  if (!phone || !isPlausiblePhone(phone)) return null;

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('channel_identities')
    .select('account_id')
    .eq('phone_e164', phone)
    .limit(1);
  if (error) throw new Error(`phone lookup failed: ${error.message}`);
  return data && data.length ? data[0].account_id : null;
}

/**
 * One phone, one account. Call before binding a phone to an account.
 *
 * @param {string} phoneRaw
 * @param {string} accountId
 * @returns {Promise<{ ok: boolean, phone?: string, reason?: 'invalid'|'phone_taken', accountId?: string }>}
 */
async function assertPhoneFreeForAccount(phoneRaw, accountId) {
  const phone = normalizePhoneNumber(phoneRaw);
  if (!phone || !isPlausiblePhone(phone)) {
    return { ok: false, reason: 'invalid' };
  }
  const owner = await findAccountIdByPhone(phone);
  if (owner && owner !== accountId) {
    return { ok: false, reason: 'phone_taken', accountId: owner, phone };
  }
  return { ok: true, phone };
}

function isPhoneConflictError(err) {
  const code = err && err.code ? String(err.code) : '';
  const message = err && err.message ? String(err.message) : '';
  return code === PHONE_CONFLICT_CODE || /already bound to a different flizy account/i.test(message);
}

/**
 * Store a verified phone on an identity (fill or refresh).
 * Never changes which account the identity belongs to.
 *
 * @param {string} channel
 * @param {string} externalId
 * @param {string} phoneRaw verified phone only (WA contact metadata / TG contact share)
 * @returns {Promise<{ ok: boolean, phone?: string, reason?: 'invalid'|'unknown_identity'|'phone_taken' }>}
 */
async function setIdentityPhone(channel, externalId, phoneRaw) {
  const ch = assertChannel(channel, 'setIdentityPhone');
  const id = normalizeExternalId(externalId);
  const phone = normalizePhoneNumber(phoneRaw);
  if (!id || !phone || !isPlausiblePhone(phone)) {
    return { ok: false, reason: 'invalid' };
  }

  const bound = await getAccountByIdentity(ch, id);
  if (!bound?.identity?.account_id) {
    return { ok: false, reason: 'unknown_identity' };
  }

  const free = await assertPhoneFreeForAccount(phone, bound.identity.account_id);
  if (!free.ok) {
    return { ok: false, reason: free.reason === 'invalid' ? 'invalid' : 'phone_taken' };
  }

  const supabase = getSupabase();
  const { error } = await supabase
    .from('channel_identities')
    .update({ phone_e164: phone })
    .eq('channel', ch)
    .eq('external_id', id);

  if (error) {
    if (isPhoneConflictError(error)) return { ok: false, reason: 'phone_taken' };
    throw new Error(`identity phone update failed: ${error.message}`);
  }
  return { ok: true, phone };
}

/**
 * Ensure an account + identity exist for a chat id.
 *
 * WhatsApp additionally bridges the legacy users row (Phase 0 ledger) so old
 * senders keep their credit. Other channels never touch that table here.
 *
 * @param {string} channel
 * @param {string} externalId
 */
async function getOrCreateAccountForIdentity(channel, externalId) {
  const ch = assertChannel(channel, 'getOrCreateAccountForIdentity');
  const id = normalizeExternalId(externalId);
  if (!id) throw new Error('identity create failed: empty external id');

  const existing = await getAccountByIdentity(ch, id);
  if (existing) return { ...existing, isNew: false };

  const supabase = getSupabase();
  let accountId = null;
  let legacy = null;

  if (ch === CHANNELS.WHATSAPP) {
    const { data } = await supabase
      .from('users')
      .select('id, phone, balance_eth, account_id, wallet_address')
      .eq('phone', id)
      .maybeSingle();
    legacy = data || null;
    accountId = legacy?.account_id || null;
  }

  if (!accountId) {
    const { data: account, error: accErr } = await supabase
      .from('accounts')
      .insert({
        balance_eth: legacy?.balance_eth ?? 0,
        agent_wallet_address: legacy?.wallet_address || null,
      })
      .select('*')
      .single();
    if (accErr) throw new Error(`account create failed: ${accErr.message}`);
    accountId = account.id;

    if (legacy?.id) {
      await supabase.from('users').update({ account_id: accountId }).eq('id', legacy.id);
    }
  }

  const { data: identity, error: idErr } = await supabase
    .from('channel_identities')
    .insert({
      account_id: accountId,
      channel: ch,
      external_id: id,
    })
    .select('*')
    .single();

  if (idErr) {
    // Race: another insert won
    if (idErr.code === '23505') {
      const raced = await getAccountByIdentity(ch, id);
      if (raced) return { ...raced, isNew: false };
    }
    throw new Error(`identity create failed: ${idErr.message}`);
  }

  const { data: account, error: fetchErr } = await supabase
    .from('accounts')
    .select('*')
    .eq('id', accountId)
    .single();
  if (fetchErr) throw new Error(fetchErr.message);

  return {
    identity: {
      ...identity,
      wa_sender_id: identity.external_id,
      wa_phone_e164: identity.phone_e164,
    },
    account,
    isNew: true,
  };
}

/** @param {string} waSenderId */
async function getOrCreateAccountForSender(waSenderId) {
  return getOrCreateAccountForIdentity(CHANNELS.WHATSAPP, waSenderId);
}

/**
 * Create a one-time link code for an account (site).
 * The same code works on every channel: identity is proven by the fact that
 * only a logged-in account holder can generate one.
 *
 * @param {string} accountId
 * @returns {Promise<{ code: string, expiresAt: string, waDeepLink: string, telegramDeepLink: string|null }>}
 */
/**
 * Retire an account's outstanding link codes.
 *
 * Shared by both mint paths. Expires rather than deletes, so a person who taps
 * an older deep link is told the code expired instead of that it never existed,
 * and so the attempt stays on record.
 *
 * Never throws: failing to tidy up must not stop the owner getting a code.
 */
async function expireOutstandingLinkCodes(supabase, accountId) {
  if (!accountId) return;
  const now = Date.now();
  // A second back, not this instant. The expiry check is `expires_at < now`, so
  // writing the current timestamp leaves the code valid for the remainder of
  // that millisecond. That is nothing in practice and everything in a test,
  // which is how it surfaced: the retire test passed alone and failed under the
  // full suite, where the two calls landed in the same millisecond.
  const retiredAt = new Date(now - 1000).toISOString();
  const { error } = await supabase
    .from('link_codes')
    .update({ expires_at: retiredAt })
    .eq('account_id', accountId)
    .is('used_at', null)
    .gt('expires_at', new Date(now).toISOString());
  if (error) console.warn('[link] could not retire previous codes:', error.message);
}

async function createLinkCode(accountId) {
  const supabase = getSupabase();
  const code = generateLinkCode();
  const expiresAt = new Date(Date.now() + config.linkCodeTtlMs).toISOString();

  // Retire whatever is still outstanding for this account first.
  //
  // Nothing rate limits this route, so every press of the button used to leave
  // another live credential standing for its full ten minutes, and the product
  // already told people otherwise: every refusal in the router says to generate
  // a new one, which reads as the old one being finished. Now it is. Expired
  // rather than used, so the refusal says "expired", which is what happened.
  await expireOutstandingLinkCodes(supabase, accountId);

  const { error } = await supabase.from('link_codes').insert({
    account_id: accountId,
    code,
    expires_at: expiresAt,
  });
  if (error) throw new Error(`link code create failed: ${error.message}`);

  const bot = config.botWhatsAppNumber || '';
  const prefill = encodeURIComponent(`flizy link ${code}`);
  const waDeepLink = bot
    ? `https://wa.me/${bot}?text=${prefill}`
    : `https://wa.me/?text=${prefill}`;

  const tgBot = config.telegramBotUsername || '';
  const telegramDeepLink = tgBot ? `https://t.me/${tgBot}?start=${code}` : null;

  return { code, expiresAt, waDeepLink, telegramDeepLink };
}

/**
 * Bind a chat identity to the account that owns the code, and burn the code.
 *
 * A valid site code is a deliberate bind or rebind of that one identity. It
 * never merges accounts and never moves another channel's identity.
 *
 * @param {string} channel
 * @param {string} externalId
 * @param {string} codeRaw
 * @param {string} [verifiedPhone] verified phone when the channel supplies one
 * @param {{ displayHandle?: string|null }} [opts] optional display handle (e.g. Telegram @username)
 * @returns {Promise<{ ok: boolean, reason?: string, message?: string, account?: object, identity?: object, phone?: string|null, linkedAccountId?: string }>}
 */
async function consumeLinkCode(channel, externalId, codeRaw, verifiedPhone, opts = {}) {
  const supabase = getSupabase();
  const ch = assertChannel(channel, 'consumeLinkCode');
  const id = normalizeExternalId(externalId);
  const phone =
    verifiedPhone && isPlausiblePhone(verifiedPhone)
      ? normalizePhoneNumber(verifiedPhone)
      : null;
  const code = String(codeRaw || '')
    .trim()
    .toUpperCase();

  if (!id) return { ok: false, reason: 'invalid' };

  // Above the lookup on purpose, exactly like the PIN path: a locked-out guesser
  // must not learn whether the code they tried exists.
  const lock = await linkLockState(ch, id);
  if (lock.locked) {
    console.warn(`[link] refused, locked out channel=${ch} until=${lock.until}`);
    return {
      ok: false,
      reason: 'locked_out',
      lockedUntil: lock.until,
      retryAfterMs: lock.remainingMs,
      retryAfterText: lock.retryAfterText,
    };
  }

  // Deliberately not filtered on used_at. A code that exists but is spent has to
  // be told apart from a code that never existed: the first is a real code the
  // account holder was issued, the second is a guess. Filtering here made them
  // look identical, which meant re-clicking your own stale link counted as brute
  // force. The dashboard renders one single-use code with both a WhatsApp and a
  // Telegram button, so spending it on one and then trying the other is a normal
  // thing to do, not an attack.
  const { data: row, error } = await supabase
    .from('link_codes')
    .select('*')
    .eq('code', code)
    .maybeSingle();

  if (error) throw new Error(error.message);

  // Only a code that does not exist at all counts as a guess. At 50 bits a brute
  // forcer lands here essentially every time, so nothing is lost by being
  // generous to codes we really did issue.
  if (!row) {
    const counted = await recordFailedLinkAttempt(ch, id);
    return {
      ok: false,
      reason: 'invalid',
      attempts: counted.attempts,
      attemptsLeft: counted.attemptsLeft,
      lockedForMs: counted.lockedForMs,
      retryAfterText: counted.retryAfterText,
    };
  }
  if (row.used_at) {
    return { ok: false, reason: 'used', usedByChannel: row.used_by_channel || null };
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false, reason: 'expired' };
  }

  // A closed sign-in must not spend the code. The next password sign-in
  // clears the pause, and an older deleted_at, and the same code still works.
  const { data: owner, error: ownerErr } = await supabase
    .from('accounts')
    .select('deleted_at, deactivated_at')
    .eq('id', row.account_id)
    .maybeSingle();
  if (ownerErr) {
    if (!isMissingClosureColumn(ownerErr)) throw new Error(ownerErr.message);
  } else if (!owner || closureOf(owner) !== 'open') {
    return { ok: false, reason: 'closed' };
  }

  // A chat already on a different site account stays there. Moving it would
  // take its phone, its claims and its requests away from that account on the
  // strength of a code, and the code proves only that the NEW account wants the
  // chat. Whoever holds the phone could do that to its owner. The owner moves a
  // chat by unlinking it first, which needs the PIN in chat or the password on
  // the site. The code is left unspent, but the attempt climbs the same
  // lockout ladder as a wrong code: each refusal warns the owner's other
  // chats, and without a limit a retried code would flood them.
  //
  // A chat that only has the account chat made for it on first contact (no
  // email, so nobody signed up for it) still moves: that account has no other
  // identity, and the person holding the chat is the person it was made for.
  const existing = await getAccountByIdentity(ch, id);
  const previousAccount = existing?.account || null;
  const crossAccount = Boolean(previousAccount?.id) && previousAccount.id !== row.account_id;
  if (crossAccount && previousAccount.email) {
    await recordFailedLinkAttempt(ch, id);
    return { ok: false, reason: 'linked_elsewhere', linkedAccountId: previousAccount.id };
  }

  // One phone, one account. Fail loudly and leave the code unburned so the user
  // can link the right account after resolving it.
  if (phone) {
    const free = await assertPhoneFreeForAccount(phone, row.account_id);
    if (!free.ok && free.reason === 'phone_taken') {
      return { ok: false, reason: 'phone_bound_elsewhere', phone };
    }
  }

  // Burn the code BEFORE binding, and let the burn decide who wins.
  //
  // This used to sit after the bind, as bookkeeping. Two redemptions of one code
  // arriving together both read it as unused, both bound, and only then did one
  // of them mark it spent: a single-use credential attached two chat identities
  // to the account, and because both callers were told ok the owner saw their
  // own link succeed with no sign anything else had happened. The dashboard puts
  // the code in a wa.me and a t.me deep link, so the code travels in URLs that
  // get forwarded, which is how a second holder gets one.
  //
  // `is('used_at', null)` makes this a compare-and-swap on a unique row, so
  // exactly one caller can observe a row coming back. Everyone else reads as
  // already spent, which is what they are.
  const { data: burned, error: burnErr } = await supabase
    .from('link_codes')
    .update({
      used_at: new Date().toISOString(),
      used_by_channel: ch,
      used_by_external_id: id,
    })
    .eq('id', row.id)
    .is('used_at', null)
    .select('id');
  if (burnErr) throw new Error(burnErr.message);
  if (!burned || burned.length === 0) {
    // Lost the race. Someone else spent this code between the read above and
    // here, so there is no authority left to grant.
    return { ok: false, reason: 'used', usedByChannel: null };
  }

  /** Hand the code back, so a failed bind does not strand the owner. */
  const unburn = async () => {
    const { error } = await supabase
      .from('link_codes')
      .update({ used_at: null, used_by_channel: null, used_by_external_id: null })
      .eq('id', row.id);
    if (error) console.error('[link] could not release code after failed bind:', error.message);
  };

  // The identity write moved to lib/channelBind.js so the OAuth callback cannot
  // reimplement it and quietly drop a protection. Policy "move" is passed
  // because a link code is a fresh single-use proof of intent for one specific
  // account, and by this point the only move left is off an account chat made
  // for itself (a site account was refused above). OAuth has no equivalent
  // proof and passes "reject".
  //
  // The phone travels as an extra column rather than through setIdentityPhone,
  // because the one-phone-one-account check already ran above, against the
  // account that issued the code. The database trigger is still the backstop
  // and surfaces here as a phone conflict.
  try {
    await bindChannelIdentity(supabase, {
      accountId: row.account_id,
      channel: ch,
      externalId: id,
      rebindPolicy: REBIND_POLICY.MOVE,
      // Display only. Claims and future routing match external_id, not the handle.
      displayHandle: opts.displayHandle || null,
      extraColumns: phone ? { phone_e164: phone } : {},
    });
  } catch (err) {
    // The code was already spent above, so every exit from here has to release
    // it or the owner is left holding a dead code and no binding.
    await unburn();
    if (isPhoneConflictError(err)) {
      return { ok: false, reason: 'phone_bound_elsewhere', phone };
    }
    // The sentence names the chat already on the account. The bind layer writes
    // it, and this returns it so the bot can say it. A database error stays a
    // thrown error.
    if (err instanceof BindError && err.code === 'ALREADY_LINKED_DIFFERENT') {
      return { ok: false, reason: 'already_linked', message: err.message };
    }
    throw new Error(err.message || String(err));
  }

  // Keep the legacy users row pointing at the site account (WhatsApp ledger)
  if (ch === CHANNELS.WHATSAPP) {
    await supabase.from('users').update({ account_id: row.account_id }).eq('phone', id);
  }

  // A correct code is the only thing that clears the counter, same rule as a
  // correct PIN.
  await clearLinkAttempts(ch, id);

  const bound = await getAccountByIdentity(ch, id);
  return {
    ok: true,
    account: bound?.account,
    identity: bound?.identity,
    phone: bound?.identity?.phone_e164 || null,
  };
}

/**
 * Create a bare account (site signup stub). No custody yet.
 */
async function createAccountStub(displayName) {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('accounts')
    .insert({
      display_name: displayName || null,
      agent_wallet_address: null,
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Soft-refresh a chat's display_handle when the user uses the bot, so others can
 * pay them by @name on Flizy (neither Telegram's Bot API nor Discord resolves a
 * name to a user). Only an identity that already exists is updated, and only
 * when the name changed. Never throws; never invents a handle.
 *
 * @param {string} channel
 * @param {string} externalId the platform's user id
 * @param {string|null|undefined} username bare name, without @
 * @param {RegExp} shape what a name on that platform may look like
 */
async function refreshDisplayHandle(channel, externalId, username, shape) {
  const id = normalizeExternalId(externalId);
  const handle = String(username || '')
    .trim()
    .replace(/^@+/, '');
  if (!id || !handle || !shape.test(handle)) return;

  try {
    const supabase = getSupabase();
    const { data: existing, error: readErr } = await supabase
      .from('channel_identities')
      .select('id, display_handle')
      .eq('channel', channel)
      .eq('external_id', id)
      .maybeSingle();
    if (readErr || !existing) return;
    if (String(existing.display_handle || '') === handle) return;

    const { error: upErr } = await supabase
      .from('channel_identities')
      .update({ display_handle: handle })
      .eq('id', existing.id);
    if (upErr) {
      console.warn(`[identity] refresh ${channel} handle:`, upErr.message);
    }
  } catch (err) {
    console.warn(`[identity] refresh ${channel} handle:`, err && err.message ? err.message : err);
  }
}

/** Telegram @username, taken as the Bot API reports it for the sender. */
function refreshTelegramDisplayHandle(externalId, username) {
  return refreshDisplayHandle(CHANNELS.TELEGRAM, externalId, username, /^[\s\S]+$/);
}

/** Discord username: 2 to 32 of letters, digits, underscore and period. */
function refreshDiscordDisplayHandle(externalId, username) {
  return refreshDisplayHandle(CHANNELS.DISCORD, externalId, username, /^[A-Za-z0-9_.]{2,32}$/);
}

module.exports = {
  CHANNELS,
  normalizeChannel,
  isKnownChannel,
  assertChannel,
  isDeliverableChannel,
  normalizeExternalId,
  normalizeSenderId,
  identityTransferKey,
  getAccountByIdentity,
  getAccountByWaSender,
  getOrCreateAccountForIdentity,
  getOrCreateAccountForSender,
  listIdentitiesForAccount,
  findAccountIdByPhone,
  assertPhoneFreeForAccount,
  setIdentityPhone,
  createLinkCode,
  consumeLinkCode,
  createAccountStub,
  refreshTelegramDisplayHandle,
  refreshDiscordDisplayHandle,
};

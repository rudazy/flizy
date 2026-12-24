/**
 * Flizy WhatsApp client.
 *
 * This file is an adapter, not the product. Everything WhatsApp specific lives
 * here: the web session, echo suppression, LID/phone extraction and chat rules.
 * The moment a message is understood as user input it goes to lib/router, which
 * is the same code path Telegram uses.
 */

const fs = require('fs');
const path = require('path');
// Installed before the requires below, so a throw while loading them is
// reported rather than silent. lib/sentry loads dotenv itself, because the
// env is otherwise not read until lib/runtime, further down.
const { initSentry, installProcessHandlers, reportHeartbeat } = require('./lib/sentry');
initSentry('flizy-whatsapp');
installProcessHandlers('flizy-whatsapp');
const { Client, LocalAuth, WAState } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const { config } = require('./lib/config');
const {
  chain,
  provider,
  opsWallet,
  escrowWallet,
  addressUrl,
  getOpsBalanceEth,
  assertSchema,
  checkSecurityConfig,
  supabase,
} = require('./lib/runtime');
const { publicErrorMessage } = require('./lib/sanitize');
const { CHANNELS } = require('./lib/identity');
const { normalizePhoneNumber, isPlausiblePhone } = require('./lib/phone');
const { isBotSelfChat } = require('./lib/whatsappSelfChat');
const { registerChannelSender, startOutboxDrain, notifyAccount } = require('./lib/notify');
const { startApprovalWatcher } = require('./lib/chatApprovals');
const { startLimitOrderWatcher } = require('./lib/limitOrders');
const { startReconciler } = require('./lib/reconcile');
const { startRewardsWorker } = require('./lib/rewards');
const { startMerchantReferralWorker } = require('./lib/merchantReferral');
const { registerClaimEmailSender, startClaimReminderWorker } = require('./lib/claimEmailNotice');
const { startClaimExpiryWorker } = require('./lib/claimExpiry');
const { startApprovalWorker } = require('./lib/custody/approvals');
const { startApiKeyNoticePump } = require('./lib/apiKeyNotices');
const { startApiPayoutWorker } = require('./lib/api/payoutWorker');
const { startApiWebhookWorker } = require('./lib/api/webhookWorker');
const { startApiPaymentWatcher } = require('./lib/api/paymentWatcher');
const { requestPaymentNotice } = require('./lib/paymentNotice');
const { startAmmora } = require('./lib/ammora/boot');
const { registerLoop, startHeartbeat } = require('./lib/heartbeat');
const { wake } = require('./lib/pace');
const { wakeOnChange } = require('./lib/realtimeWake');
const router = require('./lib/router');

const CHANNEL = CHANNELS.WHATSAPP;

let botWhatsAppNumber = config.botWhatsAppNumber || '';

/**
 * Last bot outbound body per chat. Message yourself delivers our own replies
 * back as fromMe, so we must never read them as user input.
 * @type {Map<string, { body: string, at: number }>}
 */
const lastBotOutbound = new Map();

// ---------------------------------------------------------------------------
// WhatsApp helpers
// ---------------------------------------------------------------------------

/** Canonical sender digits (also the identity key for this channel). */
function peerPhone(message) {
  const raw = message.fromMe ? message.to || message.from : message.from;
  return normalizePhoneNumber(raw);
}

/**
 * Chat id to send into (works when getChat() is broken — common with LID / WA Web).
 * @param {import('whatsapp-web.js').Message} message
 */
function resolveOutboundChatId(message) {
  if (message.fromMe) {
    return message.to || message.from || null;
  }
  return message.from || message.to || null;
}

function isBlockedChatId(chatId) {
  const id = String(chatId || '');
  if (!id) return true;
  if (id.includes('@g.us')) return true;
  if (id.includes('status@broadcast')) return true;
  if (id.includes('@newsletter')) return true;
  if (id.includes('@broadcast')) return true;
  return false;
}

/**
 * Reply and remember the body so our own echo is not treated as user input.
 * Prefer reply(); never depend only on getChat (it often throws "n" on WA Web).
 */
async function botReply(message, key, text) {
  const body = String(text);
  lastBotOutbound.set(key, { body: body.trim(), at: Date.now() });

  try {
    return await message.reply(body);
  } catch (err) {
    console.warn('message.reply failed:', err && err.message ? err.message : err);
  }

  const chatId = resolveOutboundChatId(message);
  if (chatId && !isBlockedChatId(chatId)) {
    try {
      return await client.sendMessage(chatId, body);
    } catch (err) {
      console.warn('client.sendMessage failed:', err && err.message ? err.message : err);
    }
  }

  try {
    const chat = await message.getChat();
    return await chat.sendMessage(body);
  } catch (err) {
    console.error('botReply all methods failed key=', key, 'chatId=', chatId, publicErrorMessage(err));
  }
  return null;
}

/** True if this fromMe message is the bot's own recent reply (echo). */
function isBotEcho(key, rawText, fromMe) {
  if (!fromMe) return false;
  const last = lastBotOutbound.get(key);
  if (!last) return false;
  if (Date.now() - last.at > 20000) return false;
  const a = String(rawText || '').trim();
  const b = String(last.body || '').trim();
  if (!a || !b) return false;
  if (a === b) return true;
  // Multi-line prompt: match first line
  if (a.split(/\r?\n/)[0] === b.split(/\r?\n/)[0] && b.includes('\n')) return true;
  return false;
}

/**
 * Best-effort real phone from WhatsApp message context.
 * Prefers getContactLidAndPhone (pn alongside LID). Never invents a number.
 * @returns {Promise<string|null>} normalized digits or null
 */
async function extractPhoneFromWaMessage(message) {
  const chatId = message.fromMe ? message.to || message.from : message.from;
  if (!chatId) return null;

  // LID + phone pair (whatsapp-web.js)
  try {
    if (typeof client.getContactLidAndPhone === 'function') {
      const pairs = await client.getContactLidAndPhone([String(chatId)]);
      const pn = pairs && pairs[0] && pairs[0].pn;
      if (pn) {
        const digits = normalizePhoneNumber(pn);
        if (isPlausiblePhone(digits)) return digits;
      }
    }
  } catch (err) {
    console.warn('getContactLidAndPhone:', publicErrorMessage(err));
  }

  // Already a classic phone wid
  if (String(chatId).includes('@c.us')) {
    const digits = normalizePhoneNumber(chatId);
    if (isPlausiblePhone(digits)) return digits;
  }

  try {
    const contact = await message.getContact();
    const serialized = String(contact?.id?._serialized || '');
    const server = String(contact?.id?.server || '');
    if (server === 'c.us' || serialized.includes('@c.us')) {
      const digits = normalizePhoneNumber(contact.number || contact.id?.user || '');
      if (isPlausiblePhone(digits)) return digits;
    }
  } catch (err) {
    console.warn('getContact phone:', publicErrorMessage(err));
  }

  return null;
}

/**
 * Allow:
 *  - Anyone messaging the bot number (fromMe=false) — this is how friends use Flizy
 *  - Message yourself only when the operator tests on the same phone (fromMe=true)
 * Block groups, status, newsletters, and fromMe in other contacts' chats.
 *
 * getChat() often throws a bare "n" on current WhatsApp Web / LID chats — never
 * require it for allow/deny of inbound friends, and allow self-chat without it.
 */
async function isAllowedBotChat(message) {
  const chatId = message.fromMe ? message.to || message.from : message.from;
  if (isBlockedChatId(chatId)) {
    console.log(`[skip] blocked chat id ${chatId}`);
    return false;
  }

  if (!message.fromMe) {
    if (String(chatId || '').includes('@g.us')) {
      console.log(`[skip] group chat id ${chatId}`);
      return false;
    }
    return true;
  }

  // A message the bot account sent counts only in the bot's own chat. Anywhere
  // else it would act as the person on the other end (lib/whatsappSelfChat.js).
  const botUser = normalizePhoneNumber(client.info?.wid?.user || botWhatsAppNumber || '');
  if (isBotSelfChat(message, botUser, normalizePhoneNumber)) return true;
  console.log('[skip] fromMe outside the bot self chat');
  return false;
}

// ---------------------------------------------------------------------------
// Router context
// ---------------------------------------------------------------------------

/**
 * @param {import('whatsapp-web.js').Message} message
 * @param {string} externalId observed sender id (often a LID)
 */
function buildCtx(message, externalId) {
  const key = `${CHANNEL}:${externalId}`;
  return {
    channel: CHANNEL,
    externalId,
    key,
    raw: message,
    reply: (text) => botReply(message, key, text),
    // WhatsApp exposes the real number through contact metadata, never typed input
    resolveVerifiedPhone: () => extractPhoneFromWaMessage(message),
  };
}

/**
 * Outbound for notifications (no inbound message to reply to).
 * Tries @lid then @c.us when the stored id is phone-shaped — modern LIDs look
 * like 15-digit "phones" and only @lid delivers.
 * @param {string} externalId
 * @param {string} body
 */
async function sendToIdentity(externalId, body) {
  const { whatsappOutboundChatIds } = require('./lib/whatsappChatId');
  const id = String(externalId || '').split('@')[0];
  if (!id) throw new Error('missing recipient id');
  const candidates = whatsappOutboundChatIds(externalId).filter((c) => !isBlockedChatId(c));
  if (!candidates.length) throw new Error('blocked or missing chat id');

  lastBotOutbound.set(`${CHANNEL}:${id}`, { body: String(body).trim(), at: Date.now() });
  let lastErr;
  for (const chatId of candidates) {
    try {
      return await client.sendMessage(chatId, String(body));
    } catch (err) {
      lastErr = err;
      console.warn(
        `[notify] whatsapp send ${chatId} failed:`,
        err && err.message ? err.message : err
      );
    }
  }
  throw lastErr || new Error('whatsapp send failed');
}

// ---------------------------------------------------------------------------
// WhatsApp client
// ---------------------------------------------------------------------------

function resolveChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const candidates = [
    process.env.PROGRAMFILES &&
      path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] &&
      path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES &&
      path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['PROGRAMFILES(X86)'] &&
      path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

const chromeExecutable = resolveChromeExecutable();
if (chromeExecutable) {
  console.log(`Using browser: ${chromeExecutable}`);
} else {
  console.warn(
    'No system Chrome/Edge found. Install Chrome or run: npx.cmd puppeteer browsers install chrome'
  );
}

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: '.wwebjs_auth' }),
  puppeteer: {
    headless: true,
    executablePath: chromeExecutable,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  },
});

client.on('qr', (qr) => {
  console.log('Scan this QR with WhatsApp (Linked devices):');
  qrcode.generate(qr, { small: true });
});

client.on('authenticated', () => {
  console.log('WhatsApp authenticated.');
});

client.on('auth_failure', (msg) => {
  console.error('WhatsApp auth failure:', msg);
});

client.on('ready', async () => {
  botWhatsAppNumber =
    process.env.BOT_WHATSAPP_NUMBER ||
    client.info?.wid?.user ||
    client.info?.me?.user ||
    botWhatsAppNumber;

  // This process owns the WhatsApp session, so it delivers WhatsApp notifications
  registerChannelSender(CHANNEL, sendToIdentity);
  startOutboxDrain(CHANNEL, config.outboxDrainMs);
  // PIN approvals from flizy.app for plans this process is holding.
  startApprovalWatcher();

  // Telegram delivery is a stateless HTTPS call, so this process can push a
  // cross-channel notice the instant it happens instead of leaving it in the
  // outbox for the Telegram service to pick up. Sender only: draining stays
  // with the Telegram process so a queued message is never delivered twice.
  if (process.env.TELEGRAM_BOT_TOKEN) {
    try {
      const { TelegramApi } = require('./lib/telegram/api');
      const telegramApi = new TelegramApi(process.env.TELEGRAM_BOT_TOKEN);
      registerChannelSender(CHANNELS.TELEGRAM, (externalId, body) =>
        telegramApi.sendMessage(String(externalId), String(body))
      );
      console.log('Telegram notifications: direct (token present in this process).');
    } catch (err) {
      // Falling back to the outbox is correct, not fatal
      console.warn('[notify] telegram sender unavailable:', publicErrorMessage(err));
    }
  }

  console.log('Flizy WhatsApp client is ready.');
  console.log('');
  console.log(`  Bot WhatsApp (one account for everyone): +${botWhatsAppNumber}`);
  console.log('  Friends must message THAT number (via site Dashboard).');
  console.log('  Each user is identified by their own WhatsApp id (not the bot number).');
  console.log('');
  console.log(`Chain:                  ${chain.name} (${chain.chainId})`);
  console.log(`Ops wallet (gas/infra): ${opsWallet.address}`);
  console.log(`Claim escrow:           ${escrowWallet.address}`);
  console.log(`Explorer ops:           ${addressUrl(opsWallet.address)}`);
  try {
    const bal = await getOpsBalanceEth();
    console.log(`Ops ETH:                ${bal}`);
  } catch (err) {
    console.warn('Could not fetch balance at startup:', err.message);
  }
});

// ---------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------

async function handleIncomingMessage(message) {
  try {
    if (!message.body) return;

    const rawText = message.body.trim();
    if (!rawText) return;

    const allowed = await isAllowedBotChat(message);
    if (!allowed) return;

    const externalId = peerPhone(message);
    if (!externalId || externalId === 'status' || externalId.length < 6) return;

    if (externalId.startsWith('120363') && String(message.from || '').includes('@g.us')) {
      return;
    }

    const ctx = buildCtx(message, externalId);

    // Message yourself: bot replies are also fromMe — never treat them as input
    if (isBotEcho(ctx.key, rawText, message.fromMe)) {
      console.log(`[skip] bot echo ${ctx.key}`);
      return;
    }

    // WhatsApp is a shared inbox: stay silent unless this is clearly for us
    const flow = router.pendingFlowFor(ctx.key);
    const midFlow =
      flow.walletAdd ||
      flow.claimMenu ||
      flow.unlock ||
      flow.tradeSecret ||
      flow.choice ||
      flow.namedSend;
    if (!router.isFlizyCommand(ctx, rawText) && !midFlow) {
      return;
    }

    console.log(
      `[msg] fromMe=${Boolean(message.fromMe)} ${ctx.key}${
        message.fromMe ? ' (Message yourself)' : ' (inbound)'
      }`
    );

    await router.handle(ctx, rawText);
  } catch (err) {
    console.error('message handler error:', publicErrorMessage(err));
    try {
      await message.reply('Something went wrong. Please try again.');
    } catch {
      // ignore
    }
  }
}

/** Dedupe message / message_create double-fires */
const seenMessageIds = new Set();
function alreadyHandled(message) {
  const id = (message.id && message.id._serialized) || (message.id && message.id.id) || null;
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 800) {
    seenMessageIds.clear();
  }
  return false;
}

// Inbound from friends (and some self events)
client.on('message', (message) => {
  if (alreadyHandled(message)) return;
  handleIncomingMessage(message);
});

// message_create: catches Message yourself (fromMe) + some inbound that "message" misses
client.on('message_create', (message) => {
  if (alreadyHandled(message)) return;
  handleIncomingMessage(message);
});

async function main() {
  // Schema before code. A migration that has not been applied stops the process
  // here, rather than surfacing as "Something went wrong" to a user mid-flow.
  await assertSchema();
  checkSecurityConfig('flizy-whatsapp');
  // Limit orders fill from this process only. It does not wait for WhatsApp:
  // an order is a chain action and needs no chat session. The claim on each
  // order is a conditional update, so a second process could not fill one twice.
  startLimitOrderWatcher({ supabase, provider, chain });
  // Sends whose outcome was unknown (broadcast, no receipt) are settled from
  // their receipt here, also from this process only (lib/reconcile.js).
  startReconciler({ supabase, provider });
  // Rewards from charged fees, recorded once per fee, from this process only
  // (lib/rewards.js). Nothing runs while REWARDS_ENABLED is off.
  startRewardsWorker({ supabase });
  // Referred businesses that qualify (Merchant Mode) are recorded once, from
  // this process only (lib/merchantReferral.js).
  startMerchantReferralWorker({ supabase });
  // A claim sent to an email not on Flizy is emailed through the site, and
  // reminded once, from this process only (lib/claimEmailNotice.js). Nothing
  // is emailed while CLAIM_NOTIFY_EMAIL=false.
  registerClaimEmailSender();
  startClaimReminderWorker({ supabase });
  // A chat claim nobody received by its deadline is refunded to its sender,
  // from this process only (lib/claimExpiry.js).
  startClaimExpiryWorker({ supabase, provider, chain, notifyAccount });
  // Payments over a secured account's daily cap that its passkey approved are
  // sent from here, where the relayer key lives; late ones expire
  // (lib/custody/approvals.js). Each approval is claimed before it is sent.
  startApprovalWorker({ supabase, provider });
  // API key permission changes made directly in the database are emailed to
  // the platform owner through the site (lib/apiKeyNotices.js).
  startApiKeyNoticePump();
  // Flizy Pay API payouts, one at a time, from this process only
  // (lib/api/payoutWorker.js). Nothing is taken while either payout switch is
  // off; money moves only through the platform's allowance and API_RELAYER_KEY.
  startApiPayoutWorker({ supabase, provider, chain, notifyAccount, requestPaymentNotice });
  // Their webhooks, signed and sent only to public https addresses
  // (lib/api/webhookWorker.js). A failed delivery never changes a payout.
  startApiWebhookWorker({ supabase });
  // Checkout payments found in FlizyPaymentReceiver's logs, and open checkouts
  // expired (lib/api/paymentWatcher.js). The money never passes through Flizy.
  startApiPaymentWatcher({ supabase, provider, chain });
  // Ammora venue, only with AMMORA_ENABLED (lib/ammora/boot.js). The pool
  // inventory runs from this process only. Never awaited: a slow RPC must not
  // hold up WhatsApp.
  void startAmmora({ supabase, provider, inventory: true });
  // Realtime wakes (lib/realtimeWake.js): while idle these two workers poll
  // only once a minute, so the work users wait on wakes them instead. A
  // passkey approval turning signed, and a new Pay API payout, make the
  // worker's next firing run; the event itself is not read.
  wakeOnChange({
    supabase,
    name: 'passkey-approvals',
    table: 'custody_approvals',
    event: 'UPDATE',
    filter: 'status=eq.signed',
    onChange: () => wake('passkey-approvals'),
  });
  wakeOnChange({
    supabase,
    name: 'api-payouts',
    table: 'api_transactions',
    event: 'INSERT',
    filter: 'kind=eq.payout',
    onChange: () => wake('api-payouts'),
  });
  // Heartbeat (lib/heartbeat.js). The six loops above that move money are
  // registered here, so their files carry only the markTick line; every other
  // loop registers itself when it starts. The intervals match each worker's
  // own constant (test/heartbeatWiring.test.js).
  registerLoop('limit-orders', 15_000);
  registerLoop('reconciler', 60_000);
  registerLoop('claim-expiry', 10 * 60_000);
  registerLoop('passkey-approvals', 5_000);
  registerLoop('api-payouts', 5_000);
  registerLoop('payment-watcher', 15_000);
  // The live socket state read from the WhatsApp Web page. It throws before the
  // page exists and hangs if the browser is stuck; both count as unhealthy. A
  // read that is still hanging is not repeated, so a stuck page cannot collect
  // one pending call per interval.
  let stateRead = null;
  startHeartbeat({
    service: 'whatsapp',
    envName: 'HEARTBEAT_URL_WHATSAPP',
    report: reportHeartbeat,
    checkClient: async () => {
      if (stateRead) return { ok: false, reason: 'whatsapp state read still pending' };
      stateRead = client.getState().finally(() => {
        stateRead = null;
      });
      const state = await stateRead;
      return state === WAState.CONNECTED ? { ok: true } : { ok: false, reason: `whatsapp state ${state || 'unknown'}` };
    },
  });
  await client.initialize();
}

main().catch((err) => {
  if (err && (err.schemaGuard || err.securityConfig)) {
    // Operator instruction, not a crash. A stack trace would bury it.
    console.error(`\n${err.message}\n`);
  } else {
    console.error('Failed to start WhatsApp client:', err);
  }
  process.exit(1);
});

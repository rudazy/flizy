/**
 * Flizy Telegram entrypoint.
 *
 * Runs as its own process (systemd: flizy-telegram.service) against the same
 * database, engine and wallets as the WhatsApp client. Long polling, so no
 * public webhook URL is required.
 *
 * Start: node telegram.js
 */

require('dotenv').config();

// Installed before the requires below, so a throw while loading them is
// reported rather than silent. lib/sentry loads dotenv itself, because the
// env is otherwise not read until lib/runtime, further down.
const { initSentry, installProcessHandlers, reportHeartbeat } = require('./lib/sentry');
initSentry('flizy-telegram');
installProcessHandlers('flizy-telegram');
// Fails fast on shared env (Supabase, RPC, keys) before anything else starts
const {
  chain,
  provider,
  supabase,
  opsWallet,
  escrowWallet,
  addressUrl,
  assertSchema,
  checkSecurityConfig,
} = require('./lib/runtime');
const { config } = require('./lib/config');
const { TelegramBot } = require('./lib/telegram/bot');
const { startAmmora } = require('./lib/ammora/boot');
const { registerClaimEmailSender } = require('./lib/claimEmailNotice');
const { claimExpiryDays } = require('./lib/claimExpiry');
const { startHeartbeat } = require('./lib/heartbeat');

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Missing TELEGRAM_BOT_TOKEN.');
  console.error('Add it to .env (never commit it), then start again.');
  process.exit(1);
}

const bot = new TelegramBot({ token, pollTimeoutSec: config.telegramPollTimeoutSec });

async function main() {
  // Schema before code. Refuses to poll if a migration has not been applied.
  await assertSchema();
  checkSecurityConfig('flizy-telegram');

  console.log(`Chain:                  ${chain.name} (${chain.chainId})`);
  console.log(`Ops wallet (gas/infra): ${opsWallet.address}`);
  console.log(`Claim escrow:           ${escrowWallet.address}`);
  console.log(`Explorer ops:           ${addressUrl(opsWallet.address)}`);
  // Ammora venue, only with AMMORA_ENABLED (lib/ammora/boot.js). The pool
  // inventory runs from the WhatsApp process, not here.
  void startAmmora({ supabase, provider });
  // Claims made here to an email not on Flizy are emailed through the site too.
  // Reminders run from the WhatsApp process only.
  registerClaimEmailSender();
  // Heartbeat (lib/heartbeat.js): healthy while an authenticated getMe answers
  // and the long poll has returned within one poll timeout plus a minute. The
  // outbox and approval loops this bot starts register themselves.
  const pollWindowMs = config.telegramPollTimeoutSec * 1000 + 60_000;
  startHeartbeat({
    service: 'telegram',
    envName: 'HEARTBEAT_URL_TELEGRAM',
    report: reportHeartbeat,
    checkClient: async () => {
      try {
        await bot.api.getMe();
      } catch {
        return { ok: false, reason: 'telegram getMe failed' };
      }
      const fresh = bot.lastPollOkAt !== undefined && Date.now() - bot.lastPollOkAt <= pollWindowMs;
      return fresh ? { ok: true } : { ok: false, reason: 'telegram polling stalled' };
    },
  });
  // Claims made here get their deadline from CLAIM_EXPIRY_DAYS: a malformed one
  // stops the bot now, not after a hold has already moved the money.
  claimExpiryDays();
  await bot.start();
}

function shutdown(signal) {
  console.log(`\n${signal} received, stopping Telegram client.`);
  bot.stop();
  // Let the in-flight long poll settle before exiting
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  if (err && (err.schemaGuard || err.securityConfig)) {
    // Operator instruction, not a crash. A stack trace would bury it.
    console.error(`\n${err.message}\n`);
  } else {
    console.error('Failed to start Telegram client:', err.message);
  }
  process.exit(1);
});

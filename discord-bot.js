/**
 * Flizy Discord entrypoint.
 *
 * Runs as its own process (systemd: flizy-discord.service) against the same
 * database, engine and wallets as the WhatsApp and Telegram clients. It
 * connects out to Discord's gateway for interactions only, so no public URL or
 * open port is needed, and it reads no messages (lib/discord/bot.js).
 *
 * Start: node discord-bot.js
 */

require('dotenv').config();

// Installed before the requires below, so a throw while loading them is
// reported rather than silent. lib/sentry loads dotenv itself, because the
// env is otherwise not read until lib/runtime, further down.
const { initSentry, installProcessHandlers } = require('./lib/sentry');
initSentry('flizy-discord');
installProcessHandlers('flizy-discord');
// Fails fast on shared env (Supabase, RPC, keys) before anything else starts
const { chain, provider, supabase, opsWallet, escrowWallet, addressUrl, assertSchema, checkSecurityConfig } = require('./lib/runtime');
const router = require('./lib/router');
const { DiscordBot } = require('./lib/discord/bot');
const { startAmmora } = require('./lib/ammora/boot');
const { registerClaimEmailSender } = require('./lib/claimEmailNotice');
const { claimExpiryDays } = require('./lib/claimExpiry');

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) {
  console.error('Missing DISCORD_BOT_TOKEN.');
  console.error('Add it to .env (never commit it), then start again.');
  process.exit(1);
}

const bot = new DiscordBot({ token, router });

async function main() {
  // Schema before code. Refuses to connect if a migration has not been applied.
  await assertSchema();
  checkSecurityConfig('flizy-discord');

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
  // Claims made here get their deadline from CLAIM_EXPIRY_DAYS: a malformed one
  // stops the bot now, not after a hold has already moved the money.
  claimExpiryDays();
  await bot.start();
}

function shutdown(signal) {
  console.log(`\n${signal} received, stopping Discord client.`);
  bot.stop();
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  if (err && err.schemaGuard) {
    // Operator instruction, not a crash. A stack trace would bury it.
    console.error(`\n${err.message}\n`);
  } else {
    console.error('Failed to start Discord client:', err.message);
  }
  process.exit(1);
});

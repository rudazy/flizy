/**
 * Flizy Discord entrypoint.
 *
 * Runs as its own process (systemd: flizy-discord.service) against the same
 * database, engine and wallets as the WhatsApp and Telegram clients. It
 * connects out to Discord's gateway for interactions only, so no public URL or
 * open port is needed, and it reads no messages (lib/discord/bot.js).
 *
 * Start: node discord-bot.js                 (production, reads .env)
 *        FLIZY_ENV=dev node discord-bot.js   (dev, reads .env.dev only)
 * In dev the root .env is never read: see lib/envFile.js.
 */

// The env file first, so everything below reads the right one. A refusal here
// (unsafe .env.dev, unknown FLIZY_ENV) is an operator message, not a crash.
const envFile = require('./lib/envFile');
let env;
try {
  env = envFile.loadEnv();
} catch (err) {
  console.error(`\n${err.message}\n`);
  process.exit(1);
}
const envFileName = env.mode === 'dev' ? '.env.dev' : '.env';

// Installed before the requires below, so a throw while loading them is
// reported rather than silent. It reads SENTRY_DSN from the env loaded above.
const { initSentry, installProcessHandlers, reportHeartbeat } = require('./lib/sentry');
initSentry('flizy-discord');
installProcessHandlers('flizy-discord');
// Fails fast on shared env (Supabase, RPC, keys) before anything else starts
const { chain, provider, supabase, opsWallet, escrowWallet, addressUrl, assertSchema, checkSecurityConfig } = require('./lib/runtime');
const router = require('./lib/router');
const { DiscordBot } = require('./lib/discord/bot');
const { startAmmora } = require('./lib/ammora/boot');
const { registerClaimEmailSender } = require('./lib/claimEmailNotice');
const { claimExpiryDays } = require('./lib/claimExpiry');
const { startHeartbeat } = require('./lib/heartbeat');
const { Status } = require('discord.js');

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) {
  console.error('Missing DISCORD_BOT_TOKEN.');
  console.error(`Add it to ${envFileName} (never commit it), then start again.`);
  process.exit(1);
}

const bot = new DiscordBot({ token, router });

async function main() {
  // Every module is loaded by now: in dev, confirm none of them replaced a
  // .env.dev value (with a production one) before anything connects.
  envFile.assertDevEnvIntact();
  if (env.mode === 'dev') console.log('Env:                    .env.dev (dev database guard passed)');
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
  // Heartbeat (lib/heartbeat.js): healthy while the gateway client is ready and
  // its connection reports Ready. The outbox and approval loops this bot starts
  // register themselves.
  startHeartbeat({
    service: 'discord',
    envName: 'HEARTBEAT_URL_DISCORD',
    report: reportHeartbeat,
    checkClient: () => {
      const client = bot.client;
      const ready = Boolean(client) && client.isReady() && client.ws.status === Status.Ready;
      return ready ? { ok: true } : { ok: false, reason: 'discord gateway not ready' };
    },
  });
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
  if (err && (err.schemaGuard || err.securityConfig)) {
    // Operator instruction, not a crash. A stack trace would bury it.
    console.error(`\n${err.message}\n`);
  } else {
    console.error('Failed to start Discord client:', err.message);
  }
  process.exit(1);
});

# Operations

Internal runbook for people who run Flizy: setup, deployment, configuration and the
engineering rules the code is held to. Product overview lives in the
[README](../README.md). Implementation detail lives in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Prerequisites

- Node.js **18.18+** (22+ recommended; the site's Next.js 15 needs at least 18.18)
- Supabase project
- A WhatsApp account for the bot number (linked device)
- A Telegram bot token from @BotFather
- Foundry, optional, only for contracts

---

## Setup

### WhatsApp client (local or server)

```bash
cd /path/to/flizy
cp .env.example .env
# fill SUPABASE_*, GIWA_RPC, PRIVATE_KEY, BOT_WHATSAPP_NUMBER
# SITE_URL=https://flizy.app
npm install
node index.js
```

First run prints a QR code. Scan it from WhatsApp under Linked devices.

### Telegram client

Separate process, same code, same database, same wallets:

```bash
cp .env.example .env
# add TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_BOT_USERNAME
node telegram.js
```

Long polling, so no public URL and no inbound port is required. Only one process may poll a
token at a time. A second poller makes Telegram answer 409 and both stall, so never run
`node telegram.js` by hand while the service is active.

Switching to webhooks later would need a public HTTPS endpoint (nginx plus certbot),
`setWebhook` with a secret token, and verification of the
`X-Telegram-Bot-Api-Secret-Token` header on every request. No application code changes.

### Site

```bash
cd web
npm install
npm run dev
```

Production: deploy `web/` to Vercel. Set `TELEGRAM_BOT_USERNAME` there too, or the Telegram
deep-link button will not render on the dashboard.

Locally the site reads `web/.env` and `web/.env.local`. It reads the repo root `.env`, which holds
production values, only when `FLIZY_ALLOW_PROD_ENV=1` is set for that run
(`web/lib/supabase.ts`, `web/lib/server.ts`). Put anything a local dev server or build needs in
`web/.env.local`. On Vercel no `.env` file exists; the project settings supply the values.

### Database

Migrations in `supabase/migrations/` are applied by hand, in timestamp order. Never run
`supabase db push` from this folder: it is CLI-linked to the production project and applies
pending migrations with no confirmation.

- **Dev:** the guarded runner, which reads only `.env.dev` and refuses any project not
  declared as dev in two places.

  ```cmd
  node scripts\run-dev-migrations.js --dry-run --only FILE.sql
  node scripts\run-dev-migrations.js --confirm --only FILE.sql
  node scripts\verify-dev-schema.js
  ```

- **Production:** paste the file into the Supabase dashboard SQL Editor after confirming the
  project ref in the browser URL. Each migration ends with a post-condition block that
  raises if an expected object is missing.

Apply a migration to production before deploying code that needs it. The site build runs
`web/scripts/verify-schema.mjs` and refuses to build while an object the code reads is
missing.

### Contracts

```bash
cd contracts
forge install foundry-rs/forge-std
forge test
# redeploy DEX only if needed:
# node ../scripts/deploy-dex.js
```

Verification against the GIWA Sepolia Blockscout explorer, per contract:

```bash
forge verify-contract <address> src/dex/<File>.sol:<Contract> \
  --chain-id 91342 \
  --compiler-version 0.8.24+commit.e11b9ed9 \
  --num-of-optimizations 200 \
  --constructor-args <abi encoded args> \
  --verifier blockscout \
  --verifier-url "https://sepolia-explorer.giwa.io/api/"
```

No API key is required. Constructor arguments per contract are recorded in
`deployments/giwa-sepolia.json` under `verification.constructorArgs`.

### Listing a token

`script/DeployListings.s.sol` deployed IZY and MAKI and seeded the DCAT, IZY and MAKI
pools. It is a record of that run, not a reusable tool: it refuses to seed a pool that
already exists. To list another token:

1. Seed its WETH pool through the V2 router at the price of any other market it has, or
   arbitrage drains the gap. Rehearse the broadcast on an anvil fork first.
2. The deployer key also submits live user operations, so a broadcast can lose a nonce
   to it. After any failure, read the nonce, receipts and pair reserves before resending.
3. Record the token under `listings` in `deployments/giwa-sepolia.json`, add it to both
   `lib/listedTokens.js` and `web/lib/listedTokens.ts` with a logo in `web/public/tokens/`
   (the token's own art, or a mark drawn in the palette), and run `node --test test/listedTokensDrift.test.js test/tokenLogos.test.js`.
4. Pull and restart the chat services so chat resolves the new symbol.

### Refilling the tUSD faucet

The faucet's dispenser wallet sends both drops: test ETH from its own balance, and tUSD by
transfer. It needs ETH for the gas of every drop, and a tUSD balance of at least one drop
(100 tUSD). When either runs short the Fund screen says the faucet is empty and logs a
`[faucet] dispenser ...` line. Refill tUSD by transferring from the deployer, which holds
the unseeded supply (`deployments/giwa-sepolia.json`, `listings.tokens.TUSD`), and record
the transfer in that file's notes.

### Payment metrics

`node scripts/payment-metrics.js` prints weekly and monthly active payers, repeat payer
pairs and payment counts. It reads whichever database the root `.env` points at, prints
aggregates only, and writes nothing.

### Explore charts

The Explore rows read `pair_events`
(`supabase/migrations/20261103120000_pair_events.sql`). The build's schema check requires
it, so apply it before deploying. With it applied the site fills the index by itself as
`/api/tokens` is read. Rows fall back to a direct chain read until a pool's index has caught
up, so nothing shows wrong while it fills.

To load each pool's full history at once, run the backfill. It reads the chain only and
prints what it would write, unless `--confirm` is given; the database is the one named in
the file passed as `--env-file`, nothing else:

```bash
node scripts/backfill-pair-events.mjs --env-file .env
node scripts/backfill-pair-events.mjs --env-file .env --confirm
```

The Nodit webhook is optional; it only makes a trade appear sooner. Point it at
`https://flizy.app/api/webhooks/nodit` for the Swap and Sync logs of the listed pool
addresses on GIWA Sepolia, and set its signing key as `NODIT_WEBHOOK_SIGNING_KEY` on
Vercel. With the key unset the route refuses every call.

### Connect wallet

"Continue with a wallet" and the Flizy Wallet card on Account use Privy when
`NEXT_PUBLIC_PRIVY_APP_ID` is set on Vercel, otherwise the browser's injected wallet. In the
Privy dashboard, enable external wallets and add the site's origin to the allowed origins.
Wallet-mode NFT notices need the `market_tx_notices` table
(`supabase/migrations/20261022120000_market_tx_notices.sql`); apply it before deploying.
Connected-wallet transactions on Scan need the `transfers_wallet_tx_once` index
(`supabase/migrations/20261023120000_wallet_scan_rows.sql`); without it a hash handed over
twice can show twice, so apply it before deploying too.

### Transaction PIN

On testnet no transaction asks for the PIN: `txPin.required` is `false` in both
`lib/tiers.js` and `web/lib/txPin.ts`. The chat unlock still takes the PIN and account
changes still take the password. Before mainnet, set both to `true`;
`test/txPin.test.js` will then need its "ships off" case updated, which is the point.

### Featuring a task

A Flizy admin (`accounts.is_admin`) sees **Feature on Explore** at the bottom of any task
page. Featured tasks carry a Featured badge and list first on Explore; the same button
takes the mark off. The route checks the admin flag before it writes `tasks.featured_at`,
so no creator can feature their own task.

---

## Deployment (systemd)

Three units, one codebase, one `.env`:

| Unit | Process | Notes |
| --- | --- | --- |
| `flizy.service` | `node index.js` (WhatsApp) | Drives headless Chromium |
| `flizy-telegram.service` | `node telegram.js` (Telegram) | HTTPS long polling, no browser |
| `flizy-discord.service` | `node discord-bot.js` (Discord) | Gateway, slash commands only; every reply ephemeral. Notices go by direct message, only to people who have used the bot; a DM Discord refuses for good (50007, 10013) fails at once instead of retrying. A server admin (Manage Server) can limit money commands in that server to chosen networks with `/networks` (`discord_server_networks`; none chosen means every network). Install once `DISCORD_BOT_TOKEN` is set (`deploy/README-systemd.md`) |

They are deliberately separate processes. WhatsApp runs a headless Chromium and is the
fragile half: session loss, relink prompts, memory pressure. A Chromium failure must not
take Telegram payments offline as well, and a Telegram restart must not disturb a healthy
WhatsApp session.

### Git on the server

The clone at `/opt/flizy` pulls over SSH. The remote is `git@github.com:rudazy/flizy.git`.
An `https://github.com/rudazy/flizy.git` remote cannot pull: GitHub rejects an account
password, and a saved token on this host has already been refused.

Access is the read-only deploy key named `contabo` on the `rudazy/flizy` repository.
The private key stays on the server at `/root/.ssh/flizy_deploy`. Write access stays off.
This host only pulls. The clone pins that key:

```bash
git config core.sshCommand "ssh -i /root/.ssh/flizy_deploy -o IdentitiesOnly=yes"
```

That setting is local to the clone. It is not in git. A fresh clone needs the same
`core.sshCommand`, the same remote, and the matching public key
(`/root/.ssh/flizy_deploy.pub`, the single line that starts with `ssh-ed25519`)
added again as a deploy key. Do not copy the private key off the server. The
`SHA256:` fingerprint and the symbol picture are not the key.

### Install

```bash
cd /opt/flizy
git pull
npm install --omit=dev

sudo cp deploy/flizy.service /etc/systemd/system/flizy.service
sudo cp deploy/flizy-telegram.service /etc/systemd/system/flizy-telegram.service
sudo systemctl daemon-reload
sudo systemctl enable flizy flizy-telegram
sudo systemctl start flizy flizy-telegram
```

### Deploy an update

```bash
cd /opt/flizy && git pull && npm install --omit=dev
sudo systemctl restart flizy flizy-telegram
```

### Status and logs

```bash
systemctl status flizy --no-pager
systemctl status flizy-telegram --no-pager
journalctl -u flizy -f
journalctl -u flizy-telegram -f
```

### Monitoring

systemd restarts a bot that crashes, but not one that is running and unable to send. For
that, each bot pings an external dead man's switch (a Healthchecks.io style check) from
`lib/heartbeat.js`. When the pings stop, the service alerts.

**What pings, and when.** Each of the three processes pings its own check URL every
`HEARTBEAT_INTERVAL_MS` (default 60000, at least 10000), and only while it is healthy:

| Process | Client must be | Plus |
|---|---|---|
| `flizy` (WhatsApp) | `client.getState()` returns `CONNECTED` within 5 s | every loop below has ticked in time |
| `flizy-telegram` | an authenticated `getMe` answers within 5 s, and the long poll returned within the poll timeout plus 60 s | its outbox and approval loops have ticked in time |
| `flizy-discord` | the client is ready and the gateway reports `Ready` | its outbox and approval loops have ticked in time |

A loop has ticked in time when a tick finished within three of its intervals plus two
minutes. The WhatsApp process watches the outbox drain, chat approvals, limit orders, the
reconciler, rewards and merchant referrals (when on), claim reminders (when email is on),
claim expiry, passkey approvals, API key notices (when configured), Pay API payouts,
webhooks, the payment watcher, and the Ammora inventory (with `AMMORA_ENABLED`).

When a process is unhealthy it does not ping. It posts the reason to the check's `/fail`
endpoint, writes one log line (`[heartbeat] <bot> unhealthy: <reason>`), and reports to
Sentry under `alert=heartbeat`, once per new reason. A ping that fails is retried on the
next interval and never affects the bot.

**Environment (VPS only).** `HEARTBEAT_URL_WHATSAPP`, `HEARTBEAT_URL_TELEGRAM`,
`HEARTBEAT_URL_DISCORD`, and optionally `HEARTBEAT_INTERVAL_MS`. The URLs are secrets:
anyone holding one can silence or fake that alert. https only, never a `NEXT_PUBLIC_` name,
never in the repo. A bot with no URL logs `heartbeat disabled` once and runs normally.

**Website.** `GET /api/health` returns 200 with `{"ok":true}` and nothing else, and makes
no database call, so an external uptime checker can call it every minute.
`/api/health/schema` is the deeper check and does query the database.

**Setting it up (by hand, once).**

1. In the monitoring service, create one check per bot: WhatsApp, Telegram, Discord.
   Period 1 minute, grace 5 minutes (raise the grace if restarts after deploys alert).
   Point each check's notifications at you.
2. Add a fourth check of the HTTP kind for `https://flizy.app/api/health`, if the service
   offers one, or use any uptime checker for it.
3. On the VPS, put the three ping URLs in `/opt/flizy/.env`:
   `HEARTBEAT_URL_WHATSAPP=...`, `HEARTBEAT_URL_TELEGRAM=...`, `HEARTBEAT_URL_DISCORD=...`
4. Restart: `sudo systemctl restart flizy flizy-telegram flizy-discord`
5. Check the logs for `[heartbeat] <bot>: pinging every 60s while healthy.` and confirm
   each check turns green in the service.
6. Prove the alert: `sudo systemctl stop flizy-discord`, wait past period plus grace, and
   confirm the alert arrives. Then `sudo systemctl start flizy-discord` and confirm it
   recovers.

### Content Security Policy (nonces)

The site sends two CSP headers on every page:

- `Content-Security-Policy` (enforced, `web/next.config.mjs`): still allows `'unsafe-inline'` scripts.
- `Content-Security-Policy-Report-Only` (`web/middleware.ts`): the stricter policy being tried. A
  script runs only with this request's nonce, or when loaded by one that had it
  (`'strict-dynamic'`). Browsers apply the enforced header and only report what this one would
  have blocked, to `POST /api/csp-report`, which reduces each report to directive, blocked
  origin and page area and sends it to Sentry tagged `alert=csp_report_only`, once per distinct
  violation per hour.

Next.js puts the nonce on its own scripts; the two inline scripts in the layouts and every
analytics tag carry it explicitly. Every page renders per request, so each response has its own
nonce.

**Phase 2: enforce.** Only after several days in production with no unexpected
`alert=csp_report_only` events in Sentry (each one reviewed: ours fixed, third-party ones
allowed or accepted):

1. In `web/middleware.ts`, set the response header `Content-Security-Policy` instead of
   `Content-Security-Policy-Report-Only`, and pass the policy to Next in the request header
   `content-security-policy` instead of `content-security-policy-report-only`.
2. In `web/lib/contentSecurityPolicy.mjs`, have the enforced builder keep
   `upgrade-insecure-requests` in the nonce policy (it is left out only while report-only), and
   keep `report-uri /api/csp-report` so violations are still seen.
3. In `web/next.config.mjs`, remove the `Content-Security-Policy` entry from `securityHeaders`, so
   the middleware's nonce policy is the only CSP. Keep every other header.
4. Update `test/cspNonce.test.js` to pin the enforced header, run the full suite and a clean
   build, deploy to a Preview first, walk the main pages, then production.
5. Watch `alert=csp_report_only` for a few days after: a real block now breaks something.

To roll back phase 2, restore the `next.config.mjs` entry and switch the middleware back to the
report-only header names.

### Cautions

- **Never run the same WhatsApp session in two places at once.** A local run and the server
  run will fight over the linked device and one will be logged out.
- An orphaned headless Chromium can keep holding the session profile and cause
  "The browser is already running for ...`.wwebjs_auth/session`". Stop the stale browser
  processes before restarting.
- Only one process may poll a Telegram bot token. Stop the service before running the
  client by hand.

See also [`deploy/README-systemd.md`](../deploy/README-systemd.md).

---

## Environment

Copy `.env.example` to `.env` and fill it. Never commit a real `.env`.

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL` / `SUPABASE_KEY` | Database (service role on the bot host) |
| `SUPABASE_DB_PASSWORD` | Direct Postgres connection for migration scripts |
| `GIWA_RPC` | GIWA Sepolia RPC endpoint |
| `WALLET_DERIVATION_SECRET` | Required, min 32 chars. Keys every agent wallet. Same value on the VPS and on Vercel. See below |
| `PRIVATE_KEY` | Ops hot wallet. Pays gas, and owns the fee router. Not the fee destination |
| `ESCROW_PRIVATE_KEY` | Optional dedicated claim escrow key. Both bot processes and the site send from it, so each send holds the database lease for its address until the node accepts it (`lib/custody/relayerLock.js`, `web/lib/relayerLock.ts`) |
| `BOT_WHATSAPP_NUMBER` | Digits for `wa.me` deep links |
| `TELEGRAM_BOT_TOKEN` | Telegram client. Never commit it, never log it |
| `TELEGRAM_BOT_USERNAME` | Bot username, no `@`, for `t.me/…?start=CODE` links. Also set on Vercel |
| `DISCORD_BOT_TOKEN` | Discord client (`discord-bot.js`), from the Discord Developer Portal. VPS only. Never commit it, never log it. Dev uses the separate Flizy Dev application's token in `.env.dev`, started with `FLIZY_ENV=dev node discord-bot.js` (`lib/envFile.js`: the root `.env` is never read then) |
| `DISCORD_OAUTH_CLIENT_ID` / `DISCORD_OAUTH_CLIENT_SECRET` | The Discord application, on Vercel: "Sign in with Discord" on Account, Platforms, and the client id also builds the "Add to a server" and "Add to my Discord" links (`/api/discord/add`). The bot is this same application, so its `DISCORD_BOT_TOKEN` comes from it. Never commit the secret |
| `TELEGRAM_POLL_TIMEOUT_SEC` | Long poll wait, default 30 |
| `OUTBOX_DRAIN_MS` | Notification outbox poll while rows are found, default 5000. Idle, the poll rests up to 60 s; a queued row wakes it at once through Supabase Realtime, so the poll only covers a missed event or a retry |
| `SITE_URL` | Public site URL. Production: `https://flizy.app` (also set `NEXT_PUBLIC_SITE_URL` on Vercel) |
| `ADMIN_PHONES` / `ADMIN_SETUP_SECRET` | Retired. Admin is `accounts.is_admin`, set by hand in the SQL editor. The bots warn at startup if either is still set |
| `ENFORCE_TRUSTED` | Approved-destination enforcement on transfers. Keep `true`; in production the bots report `false` to Sentry and refuse to start (`scripts/check-security-settings.js` checks a file first) |
| `ENFORCE_CREDIT` | Require internal credit before a send |
| `REQUIRE_UNLOCK` | Chat moves money only after a PIN unlock. Keep `true`; in production the bots report `false` to Sentry and refuse to start. `ALLOW_WEAK_SECURITY_SETTINGS=1` starts them anyway, for an emergency only |
| `SECURITY_MAIL_SECRET` | Same value on the VPS and on Vercel. Lets a bot ask the site to email the owner when a chat is linked or unlinked. Unset: no email, reported at startup in production |
| `REQUIRE_FLIZY_PREFIX` | Retired. A recognised command works with or without a leading `flizy`. The bots warn at startup if it is still set |
| `MAX_SEND_ETH` / `DEFAULT_DAILY_SEND_LIMIT_ETH` | Per-transaction and per-day caps |
| `DEFAULT_QUICK_SEND_ETH` | Most one ETH payment to a known recipient may be without the PIN (default 0.005), and the ceiling on an account's own value. Only applies while the transaction PIN is on (`txPin` in `lib/tiers.js` and `web/lib/txPin.ts`; off on testnet). Set the same on the VPS and on Vercel |
| `PENDING_TTL_MS` / `LINK_CODE_TTL_MS` | Plan and link code lifetimes |
| `SESSION_TTL_MS` / `SESSION_MAX_MS` | Chat unlock: ends after this long without a message (default 30 min), and never later than this after the PIN was entered (default 8 h) |
| `FEES_ENABLED` / `FEE_TREASURY_ADDRESS` | Payment fees, off unless `FEES_ENABLED=true`; on needs the treasury address: the wallet that receives the swap fees (`feeRouter.treasury`), whose key is never on a server. Same values on the VPS and Vercel. Rules and rates: `lib/fees.js` (mirror `web/lib/fees.ts`). With it on, chat sends charge the fee; see [Payment fees](#payment-fees) for what is covered |
| `CHECKOUT_QUOTE_SIGNER_KEY` | The key FlizyCheckoutReceiver trusts to sign checkout fee quotes (its address is `checkoutReceiver.quoteSigner` in `deployments/giwa-sepolia.json`). Server only, on the VPS and Vercel, never `NEXT_PUBLIC_`. Unset: new checkouts go through FlizyPaymentReceiver with no fee, as before. Set to any other key: checkout creation and every quote refuse loudly. See [Payment fees](#payment-fees), API checkouts |
| `FEE_P2P_BASE_USD` / `FEE_P2P_STEP_USD` / `FEE_P2P_STEP_SIZE_USD` / `FEE_MERCHANT_BPS` / `FEE_MERCHANT_MIN_USD` / `FEE_GAS_MARGIN_BPS` / `FEE_ABSORB_MAX_MULTIPLE` / `FEE_ABSORB_DAILY_CAP_USD` / `FEE_ETH_USD_RATE` | Fee rates. Defaults: $0.02 up to $100 plus $0.01 per started $100, merchants 0.5% with at least $0.01 a payment, gas margin 20%, absorb up to 2x the tier fee within $5 a day, testnet ETH at $3,000. `feeConfig` refuses a malformed value rather than falling back |
| `REWARDS_ENABLED` / `REWARDS_START_AT` / `REWARDS_CASHBACK_BPS` / `REWARDS_REFERRAL_BPS` / `REWARDS_MERCHANT_BPS` | Rewards from charged fees, WhatsApp bot (VPS) only. Off unless `REWARDS_ENABLED=true`; on needs the start time and every share (basis points of the fee net of gas). The shares have no defaults in code and are never shown to users. `rewardsConfig` refuses a malformed value, or shares that add up to more than the fee |
| `GAS_TOPUP_ENABLED` / `GAS_TOPUP_PRIVATE_KEY` / `GAS_TOPUP_WALLET_DAILY_CAP_USD` / `GAS_TOPUP_DAILY_CAP_USD` | Gas paid for wallets through their EntryPoint deposit, off unless `GAS_TOPUP_ENABLED=true`; on needs its own key (never `PRIVATE_KEY`), on the VPS and Vercel. $0.50 per wallet and $10 across all wallets per day by default. See [Gas top-up](#gas-top-up) |
| `SWAP_FEE_BPS` / `SWAP_SLIPPAGE_BPS` | Defaults for display and quotes. Slippage above 500 (5%) is cut to 500 by every quote; an unreadable value is 100 |
| `CHAIN_GIWA_SEPOLIA_*` | Optional overrides for WETH, routers, FLZ, pair |
| `FLIZY_TREASURY` | Treasury passed at DEX deploy time (defaults to ops). The live fee destination is `feeRouter.treasury` on chain, changed with `setTreasury`, not with this variable |
| `GAS_BUFFER_ETH` | Reserve kept for gas when checking funding |
| `AMMORA_ENABLED` | Ammora venue, bots and site server. Default off; off loads nothing and reads nothing. See [Ammora venue](#ammora-venue) |
| `NEXT_PUBLIC_AMMORA_ENABLED` | Vercel only. Shows the Ammora launches view in Explore. Trade opens the token page, where Buy uses the Ammora venue. Default off |
| `AMMORA_DATA_API_URL` | Ammora Data API for launch flags and logos. Defaults to `https://ammora-giwa-sepolia-data.fly.dev` |
| `FEATURE_NFT_MARKET` / `FEATURE_NFT_MINT` / `FEATURE_TASKS` / `FEATURE_PROJECTS` / `FEATURE_TOKEN_SOCIAL` / `FEATURE_FOLLOWS` | Paused features, off unless set to `on`; same value on the VPS and on Vercel (`web/lib/features.ts`, `lib/features.js`). Off: hidden from nav, Explore, Home, search, chat help and the docs page, and every route that would start something new answers 403 `feature_paused`. Never gated: owned NFTs in Wallet, NFT send in chat, cancelling listings and offers, withdrawing sale and mint earnings (Wallet, Earnings to withdraw), cancelling a task and publishing its winners, unfollowing, and `/u/<username>` as a pay page |
| `CUSTODY_RELAYER_KEY` | VPS only. The relayer that sends chat payments through a secured account's signed permissions. Unset: chat payments use the owner key as before. See [Custody relayer](#custody-relayer) |
| `CUSTODY_PILOT_ACCOUNTS` | Vercel only. Account ids that may secure their wallet with a passkey. Empty: the section is hidden and the routes refuse |
| `CUSTODY_DELEGATE_ADDRESS` | Vercel only. The relayer's address, written into every permission a passkey signs. Must be the address of `CUSTODY_RELAYER_KEY` |
| `EMAIL_FROM` | Vercel only. The default sender, e.g. `Flizy <noreply@flizy.app>`: login and verification codes, security notices, API key notices. Unset in production: no email is sent and the site logs an error. Never a gmail.com or resend.dev address |
| `PAYMENTS_EMAIL_FROM` | Vercel only. The sender for email about money moving, e.g. `Flizy Pay <payments@flizy.app>`: claim emails and reminders, payment received, large API payouts, all with Reply-To `payments@flizy.app`. Unset: `EMAIL_FROM` |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | Vercel only. Gmail SMTP, the first transport: the Workspace mailbox it signs in as and its app password. Every From must be a "Send mail as" address of that mailbox. `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` point it at another server instead |
| `RESEND_API_KEY` | Vercel only, optional. Resend, used when SMTP is not configured or fails. Its domain must be verified for the From addresses above |
| `NODIT_WEBHOOK_SIGNING_KEY` | Vercel only, optional. The signing key of the Nodit webhook for the Explore charts. Server only, never `NEXT_PUBLIC_`. Unset: the webhook route refuses every call and the charts rely on their poller |

Treat `PRIVATE_KEY`, escrow keys and Supabase service keys as production secrets. Rotate
immediately if one is exposed.

### Ammora venue

Ammora is a separate swap venue on GIWA Sepolia, reached through `@ammora-protocol/sdk`
(pinned, loaded only when `AMMORA_ENABLED=true`). Flizy's own executor sends every Ammora
swap; the SDK only quotes and builds the call.

- **Trust anchor.** `deployments/ammora-giwa-sepolia.json` pins each Ammora contract's
  address and runtime code hash. It is self-attested (written by `scripts/ammora-pin.js`,
  not signed by Ammora). The bots check it at start and hourly; the site checks it every
  10 minutes and warns at prebuild (`web/scripts/verify-ammora.mjs`). A mismatch turns the
  Ammora venue off and nothing else. Regenerate it with `node scripts/ammora-pin.js` after an
  SDK upgrade, and review the diff.
- **Inventory.** The WhatsApp bot scans the pinned launch factory for launches and stores them
  in `ammora_pools` every 10 minutes (the SDK only routes pools with on-chain provenance). It
  also scans the pinned deployment's concentrated and compounding factories for the pool each
  launch graduates to, and stores only the pool the launch's own curve names as canonical. That
  scan has its own cursor and covers at most 1,000,000 blocks per pass, so the first backfill
  takes several passes. Launch status is read from each curve's `status()` on chain; the Data
  API only adds Ammora's flags, and a Data API outage keeps the stored ones. The site and the
  Telegram bot read that table.
- **Rules.** Flizy symbols always win: an Ammora token with a Flizy symbol is reached by
  contract address only. An Ammora trade takes no PIN on testnet, pays no Flizy fee, and does not
  count against the daily send limit. Approvals are for the exact amount, reset to zero
  first when an allowance is already there. Every swap is a call to the pinned aggregation
  router only, and its calldata is decoded and checked before sending: paid to the account's
  own smart account, the quoted amounts, no referrer or integrator fee, and only pools
  discovered from the pinned deployment's factories. A quote Ammora reports with a price impact
  over 50% is refused.
- **Schema.** `supabase/migrations/20261016140000_ammora_venue.sql` must be applied before
  this code is deployed, even with the flag off: the bots' startup schema check requires
  `ammora_pools` and `ammora_scan_state`. `20261113120000_ammora_graduated_scan.sql` adds the
  graduated-pool cursor; until it is applied that one step logs an error each pass and the
  rest of the inventory runs.
- **Turning it on.** Apply the migration, deploy, restart both bots with
  `AMMORA_ENABLED=true`, wait for the first inventory pass in the WhatsApp journal
  (`[ammora] inventory`), then set `AMMORA_ENABLED` and `NEXT_PUBLIC_AMMORA_ENABLED` on
  Vercel and redeploy.

### Payment fees

Off unless `FEES_ENABLED=true`. With it on, a chat send of ETH, FLZ or tUSD from a smart-account
wallet charges the person-to-person fee (`lib/engine/sendFee.js`), including a request or pot
payment and a claim hold for someone not on Flizy, and a payment on the site pay page
(`web/lib/payFee.ts`), and every Flizy Pay API payout (paid by the platform). Not yet:
checkouts; NFTs and older plain wallets never carry one. A send over the daily passkey limit is approved with the passkey for
exactly the payment; once it lands, its fee is collected through the daily permission, or waived
when the permission cannot take it. It is never sent on the owner key.

- **Merchant requests** (Merchant Mode, `web/lib/merchantPricing.ts`). The customer never pays a
  Flizy fee; the business fee comes out of what the business receives, and it is fixed when the
  request is made. It is 0 with fees off, 0 for a business in the pilot, 0 while the business's
  fee-free volume this calendar month (UTC) fits `MERCHANT_FREE_MONTHLY_USD`, and otherwise
  `MERCHANT_FEE_BPS` (or `FEE_MERCHANT_BPS`). A business is put in the pilot, or taken out, in
  the SQL Editor:

  ```sql
  update public.accounts set merchant_pilot_until = '2027-03-31T23:59:59Z' where username = 'shopname';
  update public.accounts set merchant_pilot_until = null where username = 'shopname';
  ```
- **In chat.** The fee is quoted when the plan is made and shown in the preview (fee, total, and
  what the recipient gets when the fee comes out of the amount); CONFIRM sends exactly that. The
  balance, Savings, daily ETH limit and passkey limit checks all count the payment plus the fee.
  When the spendable balance does not cover both, the fee comes out of the amount; below the fee
  the send is refused. The receipt names the fee.
- **Requests and pots.** The fee is always on top: a request or pot payment arrives in full, so
  when the balance does not cover the amount plus the fee, nothing is sent.
- **Claim holds.** The fee goes in the same transaction as the hold, and the preview says it is
  not refunded: a cancelled or expired claim returns the amount and keeps the fee. Its ledger
  source is the hold attempt (`claim_hold_attempts`), and the reconciler settles it with the hold.
- **Swap fees.** The fee router keeps taking its swap fee (`SWAP_FEE_BPS`) on chain. Once a swap
  made with a Flizy wallet lands, in chat, on the site or settled later by the reconciler, its
  `FeeTaken` event is recorded in the ledger as kind `swap`, charged, against the swap's transfers
  row (`lib/swapFee.js`, mirror `web/lib/swapFee.ts`), priced like any fee (a listed token from its
  own ETH pool). A fee in a token Flizy does not list is left out: its price comes from a pool its
  creator controls. Ammora swaps and swaps from an outside wallet are not recorded.
- **API checkouts.** Each checkout payment carries the merchant fee
  (`FEE_MERCHANT_BPS`, `FEE_MERCHANT_MIN_USD`), capped at a tenth of the payment, taken by
  FlizyCheckoutReceiver in the same transaction (`web/lib/checkoutQuote.ts`, mirror
  `lib/api/checkoutQuote.js`). A checkout records the receiver it was created for
  (`api_transactions.checkout_receiver`) and counts only that receiver's events, so a checkout
  made for the fee cannot be paid around it. Each payment's fee is kept on its receipt
  (`api_payment_receipts.fee_units`) and summed on the payment (`fee_amount`); the VPS watcher
  writes its ledger row (source `checkout`, kind `api_checkout`; no rewards, except on a Merchant
  Mode request, see Rewards), retrying one it
  cannot price. Rolling it out, in order: apply
  `supabase/migrations/20261203120000_api_checkout_receiver.sql`; deploy the bot and the site;
  then set `CHECKOUT_QUOTE_SIGNER_KEY` on the VPS and Vercel. Checkouts created before the key
  was set stay on FlizyPaymentReceiver until they settle or expire.
- **API payouts.** Each payout carries a fee in its asset, paid in the same redeem as the payout
  through the platform's allowance (`lib/api/payoutFee.js`, `lib/api/allowanceSend.js`). The
  payout's `fee_payer` (`api_transactions.fee_payer`) says who pays: `recipient`, the API
  default, out of the amount (the person gets the amount less the fee; one not above the fee
  fails `amount_below_fee`), or `platform`, on top (the person gets the full amount). A payout
  whose allowance or balance cannot cover what it sends fails rather than paying less. Per platform, set only by
  Flizy with `scripts/api-platform.mjs payout-fee` (`api_platforms.payout_fee_mode`): `tier` (the
  person-to-person tiers, the default), `bps` (`fee_bps` of each payout) or `none`. The fee is
  stored on the payout (`api_transactions.fee_amount`), recorded as kind `api_payout`, and shown
  on the platform's Developers page, in each payout's API response (`fee`) and in its
  `payout.confirmed` and `payout.claim_pending` webhooks. A claim payout's fee is kept if the claim is refunded.
  `supabase/migrations/20261116150000_api_payout_fee.sql` must be applied before deploying: the
  schema checks require its constraints.
- **Business accounts.** An account turns Business on from Account > Business after accepting
  the business terms (`web/lib/businessTerms.ts`, versioned; `accounts.is_business`,
  `business_terms_version`, `business_since`, migration
  `supabase/migrations/20261116140000_business_accounts.sql`, applied before deploying: the schema
  checks require its constraint). The terms say Flizy keeps the merchant fee and payers pay
  none.
- **Merchant fee.** A chat send to a business (a direct payment, a request or a pot), or a
  payment to one on the site pay page,
  carries the merchant fee (`FEE_MERCHANT_BPS`, 0.5%, at least `FEE_MERCHANT_MIN_USD`, $0.01; a payment no
  bigger than that is refused) instead of the person-to-person fee. The payer
  pays the price and sees no fee; the business is paid the price less the fee and the fee goes to
  the treasury in the same operation (`lib/engine/sendFee.js`, the executors). Over the passkey
  limit the approval covers the business's part and the fee is collected after. The ledger row is
  kind `merchant`; the business's notices say what arrived, and its history shows what Flizy
  kept. Paying your own business is a person-to-person payment. On the site, `GET /api/pay/fee` shows the payer no fee
  for a business and `/api/pay/execute` splits the price the same way (`web/lib/payFee.ts`); the
  payer's record is the price. Paying a token with ETH instead is a swap and carries no merchant fee.
  A business's history (chat `history` and the site's History, both from `lib/history.js`) shows
  each payment it received as what arrived, with what Flizy kept of the price, as the business
  terms promise.
- **Site pay page.** The fee is quoted at review (`GET /api/pay/fee`) against what the wallet can
  spend: on top when the balance covers both, otherwise out of the amount (a $5 link paid with
  exactly $5 sends $4.98). The payer sees the fee and the total, or what the payee gets; the payee
  is told only what arrived. `/api/pay/execute` plans again and refuses a fee above the one shown,
  or a balance that has moved the fee between on top and out of the amount, with the new figures.
  The payment and the fee go in one UserOp (`executeGatorCall` `calls`, mirror
  `web/lib/gatorExecute.ts`); the ledger row is the transfer's, as in chat. Paying a token with
  ETH instead (`/api/pay/swap`) is a swap and pays the swap fee only.

- **Rules.** `lib/fees.js` (mirror `web/lib/fees.ts`): the person-to-person tiers, merchants 0.5% (at least $0.01),
  the busy-network rule and its daily absorption cap, rounding. Settings: the `FEE_*` rows above.
- **Quote.** `lib/feeQuote.js` prices the fee (ETH at `FEE_ETH_USD_RATE`, tUSD at $1, FLZ from the
  Flizy FLZ/WETH pool's reserves), estimates the gas of a payment carrying its fee, and reads what
  Flizy absorbed today from the ledger.
- **Carrying the fee.** A wallet pays the payment and the fee in one all-or-nothing UserOp
  (`executeGatorCall` with `calls`, the account's ERC-7579 batch mode); a permission send makes
  both transfers in one `redeemDelegations` (`redeemCalldataMany`), so both count against the
  daily passkey limit. Both are proven on a local fork: `scripts/fees-fork-check.js`.
- **Ledger.** `fee_ledger`, one row per fee, unique per source: the fee, the price and its
  source, the gas estimate, what was absorbed, and the gas Flizy actually paid with the fee net of
  it. A row is written as `pending` before its payment is sent (nothing is sent without it), then
  moves once: `charged` when the payment lands, `waived` (with a reason) when it is not sent,
  reverts or the fee cannot be collected. A payment with no answer stays pending until the
  reconciler settles it, and settles its fee with it. Amounts are never edited.
  `supabase/migrations/20261115130000_fee_ledger.sql` and
  `supabase/migrations/20261115140000_fee_ledger_state.sql` must be applied before this code is
  deployed: the bots' startup schema check requires both.
- **Collected once.** The fee of a payment approved with the passkey is collected after it
  lands, and both the approval worker and the reconciler can reach that step. The run that
  claims it (`fee_ledger.collecting_at`, from null) sends it; any other stops. A claimed fee
  that was sent with no answer stays pending for the operator and is never sent again.
  `supabase/migrations/20261116130000_fee_ledger_collecting.sql` adds the column; until it is
  applied, such a fee is left pending, not sent.

### Rewards

- **What earns.** Each charged fee settled from `REWARDS_START_AT` earns once (`lib/rewards.js`,
  migration `20261117120000_rewards.sql`): a person-to-person or swap fee gives cashback to the
  account that paid it; a merchant fee gives a business reward to the account the payment went to
  (never the payer, who pays no fee); and either gives a referral reward to the account that
  invited the earner, only for fees settled after that invite was counted. A checkout fee earns
  like a merchant fee only on a Merchant Mode request (`api_transactions.source` `merchant`,
  which the Pay API never sets) charged as a fee (`merchant_fee_reason` `fee`), on a platform
  owned by the business that paid it: the business reward goes to that business, the referral to
  whoever invited it. Pilot, free-volume and fees-off requests pay no fee and earn nothing. Other
  checkout fees and API payout fees earn nothing. Each reward is a share of the fee net of the gas Flizy paid, or of the gross fee when
  that gas is not known.
- **Once per fee.** The bot's rewards worker reads due fees every minute, oldest first, and
  records each with `record_fee_rewards`, which marks the fee (`fee_ledger.rewards_at`) and writes
  its `reward_entries` in one statement. A second run records nothing. If a lookup fails, the
  batch stops and records nothing, so no fee loses its referral or its business; a fee whose
  record fails is retried next minute.
- **Corrections.** Entries are never edited. A correction is a row of kind `adjustment`, written
  by hand.
- **What people see.** The chat command `rewards` (also `reward`, `points`) and Account >
  Rewards show the account's points and its latest entries, named in words ("Cashback on a
  payment", "Referral reward: @name", "Business reward"), never with a share (`lib/rewardsView.js`,
  the same reader for both). One point is one dollar of reward. The balance is `reward_balance`
  (migration `20261117130000_reward_balance.sql`), summed in the database.
- **Admin view.** `/dashboard/admin/rewards` is private like the traction dashboard (admins
  only, a 404 for anyone else, never indexed) and laid out the same way: fees charged and rewards
  recorded by week, what Flizy kept, the accounts that earned, and the top earners by username,
  with or without the test and team accounts. `/api/admin/rewards` gives the weeks as CSV.
- **Testnet.** Rewards are points: nothing is paid out.

### Merchant referrals

A business that joined through another account's invite link qualifies once, and its referrer
gets extra free monthly volume on merchant requests (`lib/merchantReferral.js`, run by the bot
every 5 minutes; table `merchant_referrals`, `supabase/migrations/20261212150000_merchant_referrals.sql`).
This is apart from the fee rewards above: each is recorded on its own.

- **Qualifies when** Merchant Mode is on, the invite was counted and not blocked, and at least
  `MERCHANT_REFERRAL_MIN_PAID_REQUESTS` (10) of its requests were paid and verified, each only by
  eligible payers, from at least `MERCHANT_REFERRAL_MIN_PAYERS` (5) distinct payer groups.
- **Eligible payer.** A Flizy account (the paying wallet is its wallet) that is not the business
  or its referrer, has a phone, and shares no phone with either. Accounts sharing a phone are one
  group. Outside wallets never count.
- **Payers are not reused.** A payer counts towards one business per referrer, ever, and towards one
  business overall within `MERCHANT_REFERRAL_PAYER_COOLDOWN_DAYS` (90). The payers that counted are
  kept in `merchant_referral_payers` as HMAC-SHA256 of the phone under `MERCHANT_REFERRAL_HMAC_KEY`
  (a secret, VPS only; without it the qualifier does not run; set it once and keep it, since a new
  key makes earlier payers unrecognisable), written in the same statement as the referral
  (`record_merchant_referral`, `supabase/migrations/20261212170000_merchant_referral_payers.sql`), so
  one referrer cannot qualify several shell businesses with the same people. Businesses that
  qualified before that migration have no payer rows, so their payers are not held back.
- **Reward.** `MERCHANT_REFERRAL_ALLOWANCE_USD` extra a month for `MERCHANT_REFERRAL_MONTHS` (12)
  calendar months from the month it qualified, fixed on the row then. The site adds the
  referrer's active grants to its free volume, at most `MERCHANT_REFERRAL_ALLOWANCE_CAP_USD`. With
  the default of 0, businesses are still recorded and no one's volume changes.
- **Once.** One row per business, ever (`on conflict do nothing`). A failed read records nothing
  and is retried on the next run.
- **What people see.** The business hub shows "Businesses you referred: X joined, Y qualified"
  once one has joined.

### Claim tracking

A claim's sender can see what happened to it. Every change is a row in `claim_events`
(`lib/claimEvents.js`, migration `20261117140000_claim_events.sql`), appended and never edited:
`created` when the hold lands, `notified` when a recipient already on Flizy is told, `link_opened`
the first time someone other than the sender opens the claim link (no IP, browser or account is
kept), `claimed`, `cancelled` or `expired`, and `refunded`. Claims from before the table have no
rows and show the status the claims table gives them.

- **Chat.** `claims`, `pending` or `outgoing claims` lists the sender's open claims with their
  status, age, expiry and steps so far, and offers the cancel as before.
- **Site.** History shows each claim the reader sent with that status and timeline, its expiry,
  and Cancel claim while it is pending (`POST /api/claim/cancel`: the sender only, locked first,
  the money back through the same escrow send as a payout, `web/lib/claimPayout.ts`). A
  recipient sees only their own payment, never the sender's timeline.
- **Notices.** The sender hears in chat when a claim is claimed, when they cancel it on the site,
  and when it expired and was refunded.
- **Expiry.** A chat claim can be received for `CLAIM_EXPIRY_DAYS` (90) after it was sent; the
  deadline is set when it is created and shown in chat ("Not received by ... ? It comes back to
  you by itself."), the email, the claim page and History. A claim from before deadlines gets one
  counted from when it was sent. Past it, the claim cannot be received (a `claim_refused` event,
  reason `expired`), and the WhatsApp process (`lib/claimExpiry.js`, every 10 minutes) locks
  it, refunds it to the sender's wallet through the escrow, records `expired` then `refunded`,
  and tells the sender in chat. The refund's hash is stored on the claim before the broadcast, so
  a crash is settled from the receipt, never sent twice; when nothing reached the chain the lock
  is released and the next pass tries again. Flizy Pay API claims keep their own expiry
  (`lib/api/payoutWorker.js`).
- **Telling a recipient not on Flizy.** After the hold, chat sends the sender one message to
  forward as is: "I sent you 0.01 ETH on Flizy (testnet). Claim it here: <link>", and for a
  Telegram claim a link that opens the bot on it (`/start claim_<token>`, `lib/claimShare.js`).
  The reconciler sends the same message when it confirms a hold late. History and the claim
  page give the sender a Share claim link card (copy, WhatsApp, Telegram, the device share
  sheet); each use is a `link_shared` event (`POST /api/claim/shared`, at most 20 a claim). A
  recipient's own channel is tried first through `lib/claimNotify.js`: no channel can reach a
  non-user by email (below); WhatsApp waits for the Business API; Telegram, Discord, GitHub and
  X never can.
- **Email to a recipient not on Flizy.** On unless `CLAIM_NOTIFY_EMAIL=false` on the bots (each
  bot warns at startup when `SECURITY_MAIL_SECRET` or an https `SITE_URL` is missing). A claim
  to an email that is on no Flizy account is emailed once, right after the hold lands, and
  reminded once if still unclaimed after `CLAIM_EMAIL_REMINDER_HOURS` (72). The WhatsApp process
  also catches up, every 15 minutes, the first email for a held claim from the last 7 days that
  the bot never asked about (a restart, the site down). The bots name only the claim to `/api/internal/claim-notice` (`SECURITY_MAIL_SECRET`);
  the site reads the address from the claim and applies every rule (`web/lib/claimEmail.ts`,
  migration `20261117150000_claim_email_notices.sql`): never to an address on a Flizy account
  or one that stopped these emails, at most `CLAIM_EMAIL_PER_SENDER_DAY` (10) new addresses per
  sender and `CLAIM_EMAIL_PER_ADDRESS_DAY` (3) emails per address a day, and over
  `CLAIM_EMAIL_MIN_USD` when set. Each decision is a `claim_email_notices` row: sent, failed, or
  skipped when a rule held it back (final; counts toward no limit; migration
  `20261118120000_claim_refused_and_skipped.sql`). The address is kept only as a SHA-256 hash.
  `notified` is recorded only when the mail provider accepted it. When an email is not sent the
  claim is still held, and chat tells the sender to share the link. The email is a payment
  notification: the amount, the three steps to receive it, and one "Claim your payment" button
  to the claim page; no code, no password. The button's link carries the address after the
  `#` (`#to=`, never sent to a server), so sign-up, sign-in and the add-email form on the claim
  page start with it filled in (`web/lib/emailHint.ts`). "Stop these emails" (`/email/stop`, a button, so a mail scanner opening the
  link stops nothing) adds the hash to `email_suppressions`; payments to the address still work.
  On the claim page, a signed-in visitor can add and verify the email there, then claim. A
  refused claim attempt (not the recipient, no longer pending, already being claimed) is a
  `claim_refused` event with a reason code only, kept for the record and not shown to the
  sender. A cancelled claim whose money came back shows as Refunded.
  These go from the payments sender (`PAYMENTS_EMAIL_FROM`, see [Environment](#environment)).
  Setup before turning it on: that sender on flizy.app, with the domain's SPF, DKIM and DMARC
  records.
- **Found by email.** Account > Profile > Privacy & Visibility, "People who know my email can
  find me" (`accounts.findable_by_email`, off by default, migration
  `20261119120000_findable_by_email.sql`, `/api/account/email-findable`). On, a chat send to one
  of that account's verified emails names its @username and asks: send now (a normal transfer
  to that account's wallet, read by account id) or hold as a claim. Off, not verified, or not
  on Flizy, the send is a claim hold with nothing in the replies that differs between the three,
  including after the hold lands, so sends cannot be used to learn who has an account
  (`findOptedInAccountByEmail` in `lib/accountEmails.js`).
- **The claim page.** Signed out, `/claim/<token>` shows who sent it, the amount, that it is
  testnet and any expiry, with sign-up and sign-in: nothing about who it was sent to. Signed
  in: the sender sees the share card, the recipient can receive it (a phone claim in chat), and
  anyone else is told which identity it was sent to, masked, to add and verify. The link never
  moves money on its own.
- **Private Telegram usernames.** A Telegram user the bot cannot resolve is held by @username
  (`tguser:`). The sender is warned that whoever holds that name when they claim can receive it,
  and the hold is capped at `CLAIM_TGUSER_MAX_USD` ($20; NFTs and unpriced amounts refused). The
  first person to open its Telegram link while holding that @username pins it to their numeric
  id, once (`recipient_pinned`); from then on only that id can claim it.
- **Sender names.** Anything a recipient reads names the sender by @username or display name,
  never by phone.

### Gas top-up

Off unless `GAS_TOPUP_ENABLED=true`. With it on, a wallet's UserOp gas is paid by Flizy: just
before the UserOp, a dedicated top-up key pays `EntryPoint.depositTo(wallet)` for whatever
prefund the wallet's deposit does not cover, plus a quarter for fee movement
(`lib/gasTopup.js`, mirror `web/lib/gasTopup.ts`, called from both `executeGatorCall`s). Unused
deposit stays for the wallet's next UserOp. The wallet then needs no ETH for gas, and the reserve
the site and chat keep back for gas is zero for it.

- **Key.** `GAS_TOPUP_PRIVATE_KEY`, its own key, set on the VPS and on Vercel; never
  `PRIVATE_KEY`, which submits every UserOp and would race these for nonces (the settings refuse
  it). One top-up is in flight per key across processes, through the relayer lease
  (`relayer_locks`). Keep a small testnet ETH balance on it; out of ETH, it tops up nothing.
- **Cap.** At most `GAS_TOPUP_WALLET_DAILY_CAP_USD` per wallet over 24 hours ($0.50 by default),
  priced at `FEE_ETH_USD_RATE`. Each top-up is a row in `gas_topups` (pending, sent or failed),
  written before it is sent so a second send counts it.
- **Daily cap.** At most `GAS_TOPUP_DAILY_CAP_USD` across all wallets over 24 hours ($10 by
  default), so many wallets together cannot drain the key. Both caps are counted again once the
  row is written, so two top-ups racing past a cap are never both sent. When it is
  reached, no wallet is topped up until older top-ups leave the 24-hour window, and it is
  reported once a day per process: from the bots to the admins in chat and to Sentry, from the
  site to Sentry. `supabase/migrations/20261115150000_gas_topups_created_idx.sql` indexes that
  read; the code works without it, only slower.
- **Never a failure.** A top-up that cannot be made (off, over the cap, key out of ETH, lease
  busy, refused, unmined, reverted) only means the wallet pays its own gas as before, or the send
  refuses for want of it. Each one logs `[gas-topup] not topped up: <reason>`.
- **Never from Savings.** Gas the wallet pays itself comes from ETH outside Savings (Savings is
  set aside on Flizy's books only, so the chain would take it from there too). When only Savings
  would cover it, or Savings cannot be read, the send is refused and nothing is sent
  (`executeGatorCall` in `lib/gatorExecute.js`, mirror `web/lib/gatorExecute.ts`).
- **Merchant budget.** A customer paying a fee-free merchant request (Merchant Mode) is topped up
  from a budget of its own: `MERCHANT_GAS_DAILY_CAP_USD` across every business and
  `MERCHANT_GAS_PER_MERCHANT_DAILY_USD` per business, over 24 hours. These rows carry
  `purpose = 'merchant'` and the business's `merchant_account_id`, and never count against the
  caps above, so merchant volume cannot starve everyone else. When a merchant cap stops a top-up,
  the payment goes ahead on the customer's own gas and a `capped` row is kept for review. With
  either cap unset or 0, a merchant payment is topped up like any other.
- **Deleting a business with merchant top-ups.** `gas_topups.merchant_account_id` is
  `on delete restrict` (`20261212140000_merchant_topup_fk_restrict.sql`), so deleting such an
  account is refused rather than leaving merchant rows without their business. The rows are the
  record of gas Flizy paid, so keep them unless there is a reason not to. To delete the account,
  first move its rows to the general budget, which keeps the spend and drops only the link, then
  delete:

  ```sql
  update public.gas_topups set purpose = 'general', merchant_account_id = null
  where merchant_account_id = '<account uuid>';
  ```

  Those rows then count toward the general 24-hour caps, so do it outside a busy day or accept
  that general top-ups pause until they age out.
- **Testnet only.** A deposit can be withdrawn by the wallet's owner, so this is replaced with a
  paymaster before ownership moves to users.
- **Schema.** `supabase/migrations/20261115120000_gas_topups.sql` must be applied before this
  code is deployed, even with the switch off: the bots' startup schema check and the site build
  (`web/scripts/verify-schema.mjs`) both refuse without `gas_topups`.
- **Turning it on.** Apply the migration, deploy, generate the key and send it a little testnet
  ETH, set `GAS_TOPUP_PRIVATE_KEY` on the VPS and Vercel, restart the bots and redeploy, then set
  `GAS_TOPUP_ENABLED=true` on both. A send from a wallet with no ETH should then go through, and
  its `gas_topups` row read `sent`.

### Custody relayer

An account that secured its wallet on flizy.app (Account > Security) has a passkey on its
smart account and three signed daily permissions: 0.1 ETH, 1000 FLZ and 50 tUSD. A chat
payment of one of those assets that fits what is left today goes out as the relayer
redeeming that permission (`lib/custody/redeem.js`), not as Flizy's owner key. A send within
the limit that the relayer cannot make (no key, busy, no gas) still uses the owner key, and each
such send logs one `[custody] ... send on the owner key: <reason>` line in the journal. A send
over the limit while the relayer cannot be used is refused (journal: `cannot wait for an
approval ... refused`), and so is any send from a secured account whose limit cannot be read
(`send refused: <reason>`). Accounts without a passkey are not affected.

A payment over what is left today is never sent on the owner key. Chat replies with a one-time
`flizy.app/approve/<token>` link, valid 10 minutes; the account's passkey signs a permission
for exactly that payment, and the WhatsApp process (`startApprovalWorker` in `index.js`)
sends it with the relayer. "cancel" in chat or Cancel on the page closes it; a late one
expires. Requires `supabase/migrations/20261025120000_custody_approvals.sql` on the
database before this code is deployed: the bots' startup check and the site build both
refuse without it.

The same limit covers the payments that cannot wait for an approval, which are refused over
what is left instead:
- a chat payment to someone not on Flizy yet, whose hold goes to escrow through the
  permission (`lib/engine/executeClaim.js`);
- requests and pots in chat;
- the site's pay page (`/api/pay/execute`) and a checkout paid from the Flizy wallet, on
  the site or in chat. These go on the owner key, which the permission never sees, so
  every payment under the limit, chat sends included, counts what the permission reports
  less these payments of the last 24 hours (`lib/custody/ownerKeySpend.js`,
  `web/lib/custody/allowanceLeft.ts`). A site payment whose limit cannot be read is refused.

- **Key.** A dedicated key, never `PRIVATE_KEY`: the ops key also submits UserOps and would
  race them for nonces. Its address is `CUSTODY_DELEGATE_ADDRESS` on Vercel; a permission
  names exactly one relayer, so changing the key means re-signing.
- **One send at a time.** Chat sends and the approval worker share the relayer key across
  both bot processes, so each send holds a lease in the database from picking its nonce
  until the node accepts it (`lib/custody/relayerLock.js`,
  `supabase/migrations/20261104130000_relayer_locks.sql`); the lease frees itself after
  two and a half minutes if a process dies. A chat send that cannot get it within 20
  seconds goes on the owner key (journal: `the relayer is busy with another send`); an
  approved payment waits for the next worker pass. Apply the migration before deploying
  this code: the bots' startup check refuses without it.
- **Gas.** The relayer pays the gas for each permission send. With no gas it is skipped and
  the payment goes on the owner key; the journal says `relayer is out of gas`.
- **Unknown outcome.** The payment is reported as pending and is never sent again on the
  owner key. The reconciler settles it from its receipt and messages the account.
- **Going live** (code first, key second: with no key the bots behave as before):
  1. Merge and push.
  2. Send the relayer a little GIWA Sepolia ETH.
  3. On the VPS: `cd /opt/flizy && git pull && npm install --omit=dev`
  4. Add `CUSTODY_RELAYER_KEY=0x...` to `/opt/flizy/.env`.
  5. `sudo systemctl restart flizy flizy-telegram`
  6. Send a small payment in chat from a secured account and check that its transaction
     goes from the relayer to the DelegationManager.
- **Recovery.** `scripts/custody-remove-key.js` takes a passkey off an account while Flizy is
  still its owner; every permission that passkey signed stops working.
- **Ownership.** Flizy's key is still the owner of every account, so these limits bind the
  relayer, not Flizy. Moving ownership to the user's own wallet ships before any mainnet
  launch; until then nothing here may be described as non-custodial.

### Traction dashboard

`/dashboard/admin/traction` is private: it opens only for an account with `accounts.is_admin`
(checked on the server; anyone else gets a 404), and is never indexed. It shows the weekly
traction figures from `web/lib/traction.ts`, where every metric is defined, with or without
the test and team accounts, and `/api/admin/traction` gives the same as CSV. Counts only: no
phone, email, name or address reaches the page.

- Requires `supabase/migrations/20261111120000_traction_metrics.sql`.
- Excluded accounts are the rows of `metrics_excluded_accounts`, seeded with the admin
  accounts and @ludarep. Add one in the SQL editor:
  `insert into public.metrics_excluded_accounts (account_id, reason) values ('<id>', 'team');`
- Payments are tagged organic or incentivised from the day the migration runs; older ones
  read as untagged. A payment to a wallet in `metrics_incentive_wallets` (seeded with
  @ludarep's, the starter-pack host) is tagged with that wallet's kind.
- Weekly snapshots: `GET /api/cron/traction-snapshot` with `CRON_SECRET` as a bearer token
  writes every completed week to `metrics_weekly_snapshots`. It is not scheduled; to run it
  weekly from Vercel, add `{ "path": "/api/cron/traction-snapshot", "schedule": "0 6 * * 1" }`
  to the `crons` in `web/vercel.json`. Raise `TRACTION_DEFINITION_VERSION` when a definition
  changes, so snapshots of the old meaning stay as they were.
- **Merchant pilot.** Below the weekly figures, the Merchant Mode pilot (`web/lib/merchantPilot.ts`),
  testnet and mainnet side by side: merchants activated, requests made and paid, paid rate,
  distinct and repeat payers, payment to verified (median), businesses active in weeks 1, 2 and 4,
  qualified merchant referrals, sponsored gas spent and capped, and false paid, which must stay 0.
  The split is by the `chain_id` on each request, top-up and referral
  (`supabase/migrations/20261212160000_merchant_chain.sql`), never by the chain the deployment runs
  today; chain ids in `TESTNET_CHAIN_IDS` (GIWA Sepolia, 91342) are testnet and any other is
  mainnet, so add a new testnet there before using it. A row with no chain is counted on neither
  side and the panel says how many. It is not in the CSV or the weekly snapshots.

### Flizy Pay API payouts

A platform pays out from its own Flizy wallet over `POST /api/v1/payouts`. The site
only validates and records the payout as `accepted`; the WhatsApp process
(`startApiPayoutWorker` in `index.js`, `lib/api/payoutWorker.js`) takes one at a time and runs
it through the same engine steps as a chat send. The money moves only through the platform's
passkey-signed allowance, redeemed by a dedicated key: never the owner key, and a payout over
what is left today fails rather than waiting for anyone. Requires
`supabase/migrations/20261105120000_api_payouts.sql` before this code is deployed: the bots'
startup check and the site build both refuse without it.

- **Keys.** `API_RELAYER_KEY` on the VPS, its own key (the worker refuses one shared with
  `PRIVATE_KEY`, `CUSTODY_RELAYER_KEY` or `ESCROW_PRIVATE_KEY`), funded with a little GIWA
  Sepolia ETH for gas. Its address is `API_DELEGATE_ADDRESS` on Vercel; every allowance names
  it, so changing the key means every platform signs again.
- **Switches.** Nothing is paid unless `API_PAYOUTS_ENABLED=true` on the VPS (and on Vercel,
  where new payouts are refused while it is off) and the database switch is on
  (`node scripts/api-platform.mjs --env-file .env payouts on --confirm`). Either one off
  stops new payouts at once; queued ones wait, unrefused, until both are on.
- **Turning a platform on.** The owner does it under Account, Developers; Flizy approves
  nothing.
  1. Create the platform (Terms of service, account password) and a key with `payout`. Key
     notices go to the owner's verified email, or to their linked chat apps without one.
  2. Set limits per asset: the most per payout and the most per day. No limits row means
     that asset is refused.
  3. Add a passkey under Account, Security. An account with an API platform may add one
     (the passkey step only); the rest of securing a wallet stays with `CUSTODY_PILOT_ACCOUNTS`.
  4. Sign the allowance on Account, Developers. It is for the daily amount, so a new daily
     amount binds on chain only after they sign again.

  Flizy keeps `scripts/api-platform.mjs` for its side: `disable`/`enable` a platform,
  `revoke-payout` on a key, `payout-fee`, `limits` overrides and the database payout
  switch. `approve` still creates a platform for an account directly.
- **Unknown outcome.** The transaction hash is stored on the payout before the broadcast. A
  payout with a hash is never taken again; the worker settles it from its receipt.
- **Claims.** A payout to a phone, an email or a Telegram, Discord or GitHub id (numeric id
  only) is always held in escrow as a claim, member or not, through the same allowance; the
  claim link comes back on the payout for the platform to deliver. It expires after the
  platform's default (or the request's `claim_expiry_days`, within the platform's maximum);
  past that, or after `POST /api/v1/payouts/{id}/cancel`, the worker locks the claim and
  refunds it from escrow to the platform's wallet, and it counts as refunded only once that
  transaction is confirmed. The escrow key pays the refund's gas. Requires
  `supabase/migrations/20261106120000_api_claims.sql`; claims made in chat keep no expiry.
- **Webhooks.** A platform adds up to five https endpoints on Account, Developers (password);
  each one's signing secret is shown once and stored encrypted under `API_WEBHOOK_KEY` (64 hex
  characters, the same on Vercel and the VPS; changing it means every endpoint is added again).
  The WhatsApp process (`startApiWebhookWorker`, `lib/api/webhookWorker.js`) sends every payout
  state change, signed with `Flizy-Signature`, only to a public address on port 443: the host
  is resolved and any private, loopback or link-local answer is refused, no redirect is
  followed, and the request is cut off after 10 seconds. A failed delivery is retried with
  backoff for 24 hours, then left failed for the platform to send again; it never changes a
  payout. Requires `supabase/migrations/20261109120000_api_webhooks.sql`.
- **Large payouts.** `limits ... --notice <amount>` emails the platform's owner when a payout
  of at least that amount is accepted.
- **Checkouts.** `POST /api/v1/payments` (a key with `collect`) answers a
  `flizy.app/checkout/<id>` link; the customer pays it from any wallet through
  FlizyCheckoutReceiver with a quote the site signs (`/api/checkout/[id]/quote`), straight to
  the platform's wallet less the merchant fee, or, signed in, from their Flizy
  wallet through the same receiver (`/api/checkout/[id]/pay`: the PIN tiers, account lock,
  Savings fence, daily limit and passkey limit of any Flizy payment), or in chat: the page's Telegram link
  (`?start=co_<id>`) and WhatsApp link (`flizy checkout <id>`, shown only where the bot number
  may be public) open the bot, which pays through the same receiver after CONFIRM
  (`lib/api/checkoutPay.js`). A secured account pays in chat only up to what is left of
  today's passkey allowance, less its checkout and pay-page payments of the last 24 hours (they
  go on the owner key, which the allowance never sees); over that the bot points to the page,
  where it can be paid from another wallet. Every way pays what is still due.
  Flizy never holds the money, so no allowance or switch is involved. The page reports the transaction, and the WhatsApp process
  (`startApiPaymentWatcher`, `lib/api/paymentWatcher.js`) also reads the receiver's logs from
  a saved block (`api_payment_cursor`), so a closed page loses nothing. An RPC plan that caps
  the log range makes it halve its reads until one goes through (the log says "the RPC
  refused that block range") and keep that size; each payment is
  recorded once by `api_record_payment`. Payments add up; the checkout settles when they
  reach the amount, flagged when over. Open checkouts expire (60 minutes by default); a
  payment after that is still recorded and reported. The same pass records pay page payments
  from outside wallets (`/pay/<name>`, accounts that turned on outside payments) in
  `external_payments`, once per log whichever of the page and the watcher sees it first, and
  only the one that records it tells the payee (chat and site notice; the email goes only from
  the page). A note is added when the page reports it. Return links are accepted only on sites
  the platform registers on Account, Developers. Requires
  `supabase/migrations/20261110120000_api_payments.sql`.

### `WALLET_DERIVATION_SECRET`

Every per-account agent wallet key is `keccak256(HMAC-SHA256(secret, "flizy:agent:v2:" + account id))`.
The secret is what stops an account id from being key material on its own.

Three rules:

1. **Same value everywhere.** The bot (`/opt/flizy/.env`) and the site (Vercel project env)
   must hold the identical string. Different values mean an account resolves to one address
   in chat and a different one on the site, and funds land where the other half cannot see them.
2. **Changing it changes every agent wallet address.** Treat a change as a migration, not a
   config edit. Sweep funds off the old addresses first with `scripts/sweep-agent-wallets.js`.
3. **Missing or under 32 characters is fatal on purpose.** Both processes refuse to start or
   derive rather than fall back to the old id-only derivation.

The derivation is implemented twice, in `lib/agentWallet.js` (bot) and `web/lib/agentWallet.ts`
(site), because the web bundle cannot import root `lib/`. `test/agentWallet.test.js` and
`test/webAgentWallet.test.js` pin the same vector on both sides, so drift fails the suite.
Do not edit one without the other.

### `PIN_PEPPER` and password hashing

Unlock PINs are hashed as `scrypt(HMAC-SHA256(PIN_PEPPER, pin))` and passwords as
`scrypt(password)` at a higher cost (N 2^15). The pepper is never in the database, so a copy of
the database alone cannot be searched for 4 to 12 digit PINs.

1. **Same value everywhere, like the derivation secret.** The bots (`/opt/flizy/.env`) and the
   site (Vercel, Production and Preview) hold the identical string, at least 32 characters, and
   it must not equal any other secret or signing key. In production the bots refuse to start
   and the site's PIN routes refuse without a usable value.
   `FLIZY_ALLOW_PROD_ENV=1 node scripts/check-security-settings.js` checks a file by name only.
2. **Back it up with `WALLET_DERIVATION_SECRET`.** Losing or changing it stops every upgraded
   PIN verifying. It is recoverable: each owner sets a new PIN on the site with their password.
3. **Stored formats are versioned** (`web/lib/cryptoPin.ts`). Old hashes (`<salt>:<hash>`) still
   verify and are rewritten in the new `v2$...` format the next time the PIN or password is
   checked correctly, with a compare-and-set write that never fails the check.
4. **Do not roll the site back past this change.** Code from before it cannot read the new
   format, so a rollback would fail every login and PIN already upgraded. If something is wrong,
   fix forward.

The bot copy (`lib/cryptoPin.js`, `lib/pinPepper.js`) only verifies; `test/pinHashDrift.test.js`
holds both copies to fixed vectors.

### Signing keys: one per role

Six keys can move money on their own: `PRIVATE_KEY` (ops), `ESCROW_PRIVATE_KEY` (claim
escrow), `CUSTODY_RELAYER_KEY`, `API_RELAYER_KEY`, `GAS_TOPUP_PRIVATE_KEY` and
`FAUCET_PRIVATE_KEY`. No two may be the same key: one stolen key would empty both roles, and a
cap on one would be no cap. `lib/keyRoles.js` (bots) and `web/lib/keyRoles.ts` (site, held
equal by `test/keyRolesDrift.test.js`) enforce it. The bots refuse to start and the site
refuses to load a shared key. When `ESCROW_PRIVATE_KEY` is unset, the escrow key derived from
`PRIVATE_KEY` (testnet only) counts as a key too, and an explicit `ESCROW_PRIVATE_KEY` must not
equal that derived key. On any chain other than the named testnet, a derived escrow key is
refused outright (`lib/escrowWallet.js`, `web/lib/claimPayout.ts`).

**Before deploying a key change**, check the env files. The script prints names only:

```bash
cd /opt/flizy && FLIZY_ALLOW_PROD_ENV=1 node scripts/check-key-roles.js
node scripts/check-key-roles.js --env-file <vercel env pulled to a file outside the repo>
```

**Moving the escrow to a dedicated key.** `scripts/sweep-escrow.js` moves the escrow funds
from the derived address to the `ESCROW_PRIVATE_KEY` address. It is a dry run unless
`--broadcast` is given, needs `--chain-id`, refuses while any claim is `processing`, and sends
nothing unless the new escrow will cover every pending claim in every asset. The order of work
(stop the bots, set the key on the VPS and Vercel, sweep, start the bots) is at the top of the
script.

---

## Engineering rules

These are enforced in code review and by tests:

- No secrets in any chat, log, or client bundle. That includes the Telegram bot token, and
  it includes the message body of an unlock exchange.
- User sends and swaps sign from the **agent wallet**, never the ops key, after link.
- Transfers reach approved destinations only, when enforcement is on.
- Swaps use allowlisted routers only, and the fee is disclosed before confirm.
- Claims match on **normalized phone**, never on a chat id alone. A Telegram user id is not
  a phone number.
- One phone maps to exactly one account, across every channel.
- Chat clients are adapters. A client never enforces a money rule; the policy layer does.
- Every money path goes plan, then explicit confirm, then receipt.

---

## Repository layout

| Path | Purpose |
|------|---------|
| `index.js` | WhatsApp client (adapter) |
| `telegram.js` | Telegram client entrypoint (adapter) |
| `lib/router.js` | Channel-agnostic command router: every command lives here once |
| `lib/telegram/` | Bot API client and update loop |
| `lib/notify.js` | Cross-channel notifications and outbox drain |
| `lib/gatorExecute.js` | Smart-account executor. Per-call gas (estimate + 20%, floor 500,000, ceiling 1,000,000), refuses on a failed estimate, records the tx hash before broadcast. Mirror: `web/lib/gatorExecute.ts` |
| `lib/reconcile.js` | Runs in the WhatsApp process every minute. Settles sends whose outcome was unknown (broadcast, no receipt) from their receipt: transfers, limit orders, claim holds. No receipt after an hour: flagged and admins notified, and still rechecked, so a late receipt still settles |
| `lib/runtime.js` | Shared chain, provider, ops and escrow wallets |
| `lib/` | Identity, claims, phone, engine, dex, chains, agent wallet, escrow |
| `lib/engine/` | Intent, Policy, Plan, Execute, Receipt |
| `web/` | Next.js 15 site, dashboard and API routes |
| `contracts/src/dex/` | WETH, FLZ, FlizyToken (IZY, MAKI), V2 factory/pair/router, fee router |
| `contracts/src/` | FlizyWallet and factory |
| `deployments/` | Live addresses and verification record (GIWA Sepolia) |
| `supabase/migrations/` | Schema, applied in timestamp order |
| `scripts/sql/` | Destructive one-off SQL, never applied in order, run by hand only |
| `docs/` | Operations, architecture, swap fees, trusted addresses |
| `deploy/` | systemd units (WhatsApp and Telegram) |
| `test/` | Node test suite |
| `.env.example` | Configuration template |

---

## Component status

| Area | State |
|------|--------|
| Site identity, dashboard, link codes | Live |
| WhatsApp and Telegram clients on one engine | Live (GIWA Sepolia) |
| Channel-agnostic identity (both chat apps on one account) | Live |
| Smart-account wallets (HybridDeleGator, UserOps) | Live; Flizy's key is still the owner |
| Passkey spending limits | Pilot |
| Approved destinations and daily limits (policy layer) | Live |
| Claims to phone, email and platform ids, escrow, cancel, 90-day refund | Live |
| Claim emails, Found by email | Live |
| Payment requests, pay links, receipts, outside-wallet payments | Live |
| Payment fees, Business accounts, Rewards (points) | Live when `FEES_ENABLED=true` |
| Gas top-up | Live when `GAS_TOPUP_ENABLED=true` (testnet only) |
| Flizy Pay API checkouts and webhooks | Live |
| Flizy Pay API payouts | Built; on with `API_PAYOUTS_ENABLED=true`, for any platform that set limits and signed its allowance |
| Phone join key for LID-only WhatsApp sessions | Live |
| DEX, FLZ, IZY, MAKI, tUSD, fee router | Live on GIWA Sepolia; the tUSD / WETH pair is verified only through its twin |
| Site swap and liquidity add/remove (FLZ, IZY, MAKI, tUSD, DCAT) | Live |
| Chat buy / sell / swap / price | Live |
| Ammora venue | Live when `AMMORA_ENABLED=true` |
| Listed tokens | FLZ, IZY, MAKI and tUSD (verified) and DCAT, from `lib/listedTokens.js` |
| NFT marketplace, mints and collections, tasks, projects, token social, follows | Built, paused (`FEATURE_*`, off unless `on`) |
| More EVM chains | Chain registry ready |

---

## Testing

```cmd
npm test
```

Runs the Node test suite (policy decisions, identity rules, phone normalization, session
lock, swap quoting, router parsing). Contracts:

```bash
cd contracts && forge test
```

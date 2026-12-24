/**
 * Payments through Flizy's receivers, on the VPS: finds checkout and pay page
 * payments on chain, records checkout fees in the ledger, and expires open
 * checkouts.
 *
 * A customer pays a checkout through the receiver it was created for
 * (api_transactions.checkout_receiver). FlizyCheckoutReceiver logs
 * CheckoutPaid(invoiceId, payer, payee, token, amount, fee) and sends the
 * platform the amount less Flizy's fee; a checkout from before it is paid
 * through FlizyPaymentReceiver, which logs PaymentReceived(invoiceId, payer,
 * payee, token, amount) and forwards it all. A checkout counts only its own
 * receiver's logs, so one made for the fee cannot be paid around it. The
 * checkout page reports the
 * transaction as soon as it is sent (web/app/api/checkout/[id]/route.ts), but
 * a payer may close the page first; this watcher reads every receiver log, in
 * block order from a saved cursor (api_payment_cursor), one block behind the
 * head, and records each one that matches an API payment: its invoice id, to
 * the platform's wallet, in the payment's asset. Recording is the database's
 * api_record_payment, which counts a log once whichever side saw it first and
 * keeps the fee on the receipt; recordCheckoutFees (./checkoutQuote.js) then
 * writes each fee's ledger row.
 *
 * Every other FlizyPaymentReceiver log is a pay page payment from a wallet outside Flizy
 * (/pay/<name>). The page reports it too (web/app/api/pay/external), but only
 * while it stays open, so the watcher records it the same way
 * (web/lib/externalPay.ts): to an account that takes outside payments, in ETH
 * or a listed token, once per log in external_payments whichever side saw it
 * first. Only the side that wrote it tells the payee, in chat and in the site's
 * notices; the email goes only when the page reported it. The note is the
 * page's to add: the watcher cannot read it.
 *
 * Open checkouts past their expiry move to `expired`, with their webhook
 * event. A payment that lands later is still recorded and reported.
 */

const { ethers } = require('ethers');
const { resolveListedSendAsset } = require('../dex');
const { config } = require('../config');
const { notifyAccount, formatReceivedNotice } = require('../notify');
const { sendMerchantPaidNotices } = require('../merchantNotice');
const deployment = require('../../deployments/giwa-sepolia.json');
const { CHECKOUT_RECEIVER, CHECKOUT_PAID_TOPIC, parseCheckoutPaid, recordCheckoutFees } = require('./checkoutQuote');
const { walletKey } = require('../walletKey');
const { createPace } = require('../pace');

const RECEIVER = ethers.getAddress(deployment.paymentReceiver.address);
const IFACE = new ethers.Interface(['event PaymentReceived(bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount)']);
const TOPIC = IFACE.getEvent('PaymentReceived').topicHash;

const INTERVAL_MS = 15 * 1000;
/** Longest rest between passes while no receiver log or expiry turns up (lib/pace.js). */
const IDLE_CAP_MS = 60_000;
/**
 * Blocks per getLogs call to start with. An RPC plan can cap the range lower
 * (`-32604 ... exceeds the allowed block range`): a refused range is halved
 * and tried again, down to one block, and the size that worked is kept for
 * the next reads.
 */
const CHUNK = 2000;
/** How long one pass may keep reading while catching up, and at most how many calls. */
const TICK_BUDGET_MS = 10 * 1000;
const MAX_CALLS_PER_TICK = 200;
/** How long past its deadline a merchant request stays open to a payment already under way. */
const MERCHANT_EXPIRY_GRACE_MS = 15 * 60 * 1000;
/** On the very first run: start this far behind the head (no API payment exists before this code). */
const FIRST_RUN_BACK = 2000;
const DECIMALS = { ETH: 18, FLZ: 18, TUSD: 6 };

/** Payments below these are recorded but not announced, as on the pay page. */
const DUST = { ETH: 0.0001, FLZ: 0.01, TUSD: 0.01 };
/** Payment notices one account may get in an hour, as on the site (web/lib/incomingNotice.ts). */
const NOTICES_PER_HOUR = 30;

/** An RPC refusing a getLogs range as too wide, in the wordings nodes use. */
function isRangeRefusal(err) {
  const text = String(err && err.message ? err.message : err);
  return /block range|exceeds the (allowed|max)|range (is )?too (large|wide)|too many blocks|-3260[24]/i.test(text);
}

function makePaymentWatcher({ supabase, provider, chain, log = console, notify = notifyAccount, env = process.env, now = Date.now }) {
  const short = (err) => String(err && err.message ? err.message : err).slice(0, 160);
  /** Blocks per getLogs call: CHUNK until the RPC refuses a range, then what it accepts. */
  let chunk = CHUNK;
  /** Receiver logs read in the current tick; only tells the pace whether there was work. */
  let found = 0;

  /** The token address each asset is paid in; null for ETH. */
  function tokenFor(asset) {
    if (asset === 'ETH') return null;
    return ethers.getAddress(resolveListedSendAsset(asset, chain.id).tokenAddress).toLowerCase();
  }

  /**
   * One receiver log that belongs to an API payment, recorded once: a
   * CheckoutPaid log for a checkout made for FlizyCheckoutReceiver, with its
   * fee, or a PaymentReceived log for one from before it.
   */
  async function recordLog(entry, payments) {
    let invoiceId;
    let payer;
    let payee;
    let token;
    let units;
    let feeUnits = 0n;
    const checkoutLog = ethers.getAddress(entry.address) === CHECKOUT_RECEIVER;
    if (checkoutLog) {
      const paid = parseCheckoutPaid(entry);
      if (!paid) return 'skip';
      ({ invoiceId, payer, payee, token } = paid);
      units = paid.amount;
      feeUnits = paid.fee;
    } else {
      if (ethers.getAddress(entry.address) !== RECEIVER) return 'skip';
      const parsed = IFACE.parseLog({ topics: [...entry.topics], data: entry.data });
      if (!parsed) return 'skip';
      [invoiceId, payer, payee, token, units] = parsed.args;
    }
    const p = payments.get(String(invoiceId).toLowerCase());
    if (!p) return 'skip';
    // Only the receiver the checkout was made for counts.
    if (checkoutLog ? p.receiver !== CHECKOUT_RECEIVER.toLowerCase() : p.receiver !== null) return 'skip';
    if (feeUnits < 0n || feeUnits > units) return 'skip';
    if (String(payee).toLowerCase() !== String(p.wallet).toLowerCase()) return 'skip';
    const expected = tokenFor(p.asset);
    const paidToken = String(token).toLowerCase() === ethers.ZeroAddress ? null : String(token).toLowerCase();
    if (paidToken !== expected || units <= 0n) return 'skip';
    const { data, error } = await supabase.rpc('api_record_payment', {
      p_transaction_id: p.id,
      p_tx_hash: String(entry.transactionHash).toLowerCase(),
      p_log_index: Number(entry.index),
      p_payer: String(payer).toLowerCase(),
      p_units: units.toString(),
      p_payee_account_id: p.accountId,
      p_payee_address: String(payee).toLowerCase(),
      p_asset: p.asset,
      p_token_address: expected,
      p_amount_text: ethers.formatUnits(units, DECIMALS[p.asset]),
      p_fee_units: feeUnits.toString(),
    });
    if (error) throw new Error(error.message);
    const outcome = String(data);
    // The settling payment of a merchant request: its notices, once (lib/merchantNotice.js).
    if (outcome === 'confirmed') {
      await sendMerchantPaidNotices({ supabase, notify, siteUrl: config.siteUrl, network: chain.name || 'GIWA Sepolia', log }, p.id, String(payer).toLowerCase());
    }
    return outcome;
  }

  /** Which pay-list asset a token address is: ETH, FLZ or tUSD at its listed contract. */
  function payAssetFor(token) {
    const t = String(token).toLowerCase();
    if (t === ethers.ZeroAddress) return 'ETH';
    for (const asset of ['FLZ', 'TUSD']) {
      if (tokenFor(asset) === t) return asset;
    }
    return null;
  }

  /** One pay page payment, recorded once. The payee hears about it only when this call wrote it. */
  async function recordPayPageLog(entry) {
    const parsed = IFACE.parseLog({ topics: [...entry.topics], data: entry.data });
    if (!parsed) return 'skip';
    const [invoiceId, payer, payee, token, units] = parsed.args;
    const asset = payAssetFor(token);
    if (!asset || units <= 0n) return 'skip';
    const payeeAddr = ethers.getAddress(payee);
    const payeeKey = walletKey(payeeAddr);
    if (!payeeKey) return 'skip';
    const { data: acct, error: accErr } = await supabase
      .from('accounts')
      .select('id, accept_outside_pay')
      .eq('agent_wallet_lc', payeeKey)
      .maybeSingle();
    if (accErr) throw new Error(accErr.message);
    if (!acct || acct.accept_outside_pay !== true) return 'skip';

    const txHash = String(entry.transactionHash).toLowerCase();
    const payerAddr = String(payer).toLowerCase();
    const amount = ethers.formatUnits(units, DECIMALS[asset]);
    const tokenAddr = asset === 'ETH' ? null : String(token).toLowerCase();
    const { data: inserted, error } = await supabase
      .from('external_payments')
      .upsert(
        {
          tx_hash: txHash,
          log_index: Number(entry.index),
          invoice_id: String(invoiceId).toLowerCase(),
          payer_address: payerAddr,
          payee_account_id: acct.id,
          payee_address: payeeAddr.toLowerCase(),
          asset,
          token_address: tokenAddr,
          amount_units: units.toString(),
          amount,
          note: null,
        },
        { onConflict: 'tx_hash,log_index', ignoreDuplicates: true }
      )
      .select('id');
    if (error) throw new Error(error.message);
    const row = Array.isArray(inserted) ? inserted[0] : inserted;
    if (!row || !row.id) return 'duplicate';

    // The payee's history reads transfers by the wallet paid; the payer has no account.
    const payerShort = `${payerAddr.slice(0, 6)}...${payerAddr.slice(-4)}`;
    const fromLabel = `an outside wallet (${payerShort})`;
    const { data: transfer, error: tErr } = await supabase
      .from('transfers')
      .insert({
        account_id: null,
        phone: 'external',
        to_address: payeeAddr,
        amount_eth: amount,
        status: 'confirmed',
        tx_hash: txHash,
        kind: 'transfer',
        asset,
        token_address: tokenAddr ? ethers.getAddress(tokenAddr) : null,
        counterparty_label: payerShort,
        direction: 'out',
        note: null,
      })
      .select('id')
      .maybeSingle();
    if (tErr) throw new Error(tErr.message);
    if (transfer && transfer.id) {
      const { error: linkErr } = await supabase.from('external_payments').update({ transfer_id: transfer.id }).eq('id', row.id);
      if (linkErr) throw new Error(linkErr.message);
    }

    if (Number(amount) >= DUST[asset]) {
      try {
        await notify(acct.id, formatReceivedNotice({ amountEth: amount, asset, fromLabel }));
      } catch (err) {
        log.warn(`[pay-page] payee chat notice was not queued: ${short(err)}`);
      }
      const label = asset === 'TUSD' ? 'tUSD' : asset;
      const body = [`You received ${amount} ${label} from ${fromLabel}.`, '', `It is in your Flizy wallet: ${config.siteUrl}/dashboard/wallet`].join('\n');
      const dedupeKey = `in:${txHash}:payment-${Number(entry.index)}:${asset.toLowerCase()}`;
      // The site's hourly cap on payment notices (web/lib/incomingNotice.ts), so a
      // stream of payments cannot flood an account's notices from here either.
      const { count, error: cErr } = await supabase
        .from('account_notices')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', acct.id)
        .gte('created_at', new Date(Date.now() - 3600e3).toISOString());
      if (cErr) log.warn(`[pay-page] payee site notices could not be counted: ${short(cErr)}`);
      else if ((count || 0) >= NOTICES_PER_HOUR) log.warn('[pay-page] payee site notice skipped: hourly cap reached');
      else {
        const { error: nErr } = await supabase
          .from('account_notices')
          .upsert({ account_id: acct.id, kind: 'payment', body, dedupe_key: dedupeKey }, { onConflict: 'account_id,dedupe_key', ignoreDuplicates: true });
        if (nErr) log.warn(`[pay-page] payee site notice was not stored: ${short(nErr)}`);
      }
    }
    return 'recorded';
  }

  /** The API payments these invoice ids belong to, with their platform's wallet. */
  async function paymentsFor(invoiceIds) {
    const out = new Map();
    if (!invoiceIds.length) return out;
    const { data: rows, error } = await supabase
      .from('api_transactions')
      .select('id, platform_id, asset, invoice_id, checkout_receiver')
      .eq('kind', 'payment')
      .in('invoice_id', invoiceIds);
    if (error) throw new Error(error.message);
    for (const r of rows || []) {
      const { data: plat } = await supabase.from('api_platforms').select('account_id, wallet_address').eq('id', r.platform_id).maybeSingle();
      if (plat) {
        out.set(String(r.invoice_id).toLowerCase(), {
          id: r.id,
          asset: r.asset,
          accountId: plat.account_id,
          wallet: plat.wallet_address,
          receiver: r.checkout_receiver ? String(r.checkout_receiver).toLowerCase() : null,
        });
      }
    }
    return out;
  }

  /** Read the next stretch of receiver logs and record what is ours. Returns whether it caught up. */
  async function scanOnce() {
    const head = (await provider.getBlockNumber()) - 1;
    const { data: cursor, error } = await supabase.from('api_payment_cursor').select('last_block').eq('id', true).maybeSingle();
    if (error) throw new Error(error.message);
    const last = cursor && cursor.last_block != null ? Number(cursor.last_block) : head - FIRST_RUN_BACK;
    const from = last + 1;
    if (from > head) return true;
    let to;
    let logs;
    for (;;) {
      to = Math.min(head, from + chunk - 1);
      try {
        logs = await provider.getLogs({ address: [RECEIVER, CHECKOUT_RECEIVER], topics: [[TOPIC, CHECKOUT_PAID_TOPIC]], fromBlock: from, toBlock: to });
        found += logs.length;
        break;
      } catch (err) {
        if (!isRangeRefusal(err) || chunk === 1) throw err;
        chunk = Math.max(1, Math.floor(chunk / 2));
        log.warn(`[api-payments] the RPC refused that block range; reading ${chunk} blocks at a time`);
      }
    }
    // Block order, whichever receiver logged it.
    logs.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
    const ids = [...new Set(logs.map((l) => String(l.topics[1]).toLowerCase()))];
    const payments = await paymentsFor(ids);
    for (const entry of logs) {
      const invoice = String(entry.topics[1]).toLowerCase();
      const checkoutLog = ethers.getAddress(entry.address) === CHECKOUT_RECEIVER;
      // FlizyCheckoutReceiver pays checkouts only. A FlizyPaymentReceiver log
      // pays a checkout from before it, or else is a pay page payment: one
      // carrying a newer checkout's invoice id never counts toward it.
      const isCheckout = checkoutLog || (payments.has(invoice) && payments.get(invoice).receiver === null);
      const outcome = isCheckout ? await recordLog(entry, payments) : await recordPayPageLog(entry);
      if (outcome !== 'skip' && outcome !== 'duplicate') log.info(`[${isCheckout ? 'api-payments' : 'pay-page'}] ${outcome} in block ${entry.blockNumber}`);
    }
    // Moved on only after every log in the stretch is recorded, so a failure
    // reads the same stretch again; recording twice is harmless.
    const { error: upErr } = await supabase.from('api_payment_cursor').update({ last_block: to, updated_at: new Date().toISOString() }).eq('id', true);
    if (upErr) throw new Error(upErr.message);
    return to >= head;
  }

  /**
   * Open checkouts past their expiry. A merchant request waits
   * MERCHANT_EXPIRY_GRACE_MS more: new payments are refused from its deadline
   * (the pay routes check it), but one started before the deadline and
   * confirmed just after still finds the request open, and settles it.
   */
  async function expire() {
    const { data: rows, error } = await supabase
      .from('api_transactions')
      .select('id, source, expires_at')
      .eq('kind', 'payment')
      .eq('state', 'accepted')
      .lt('expires_at', new Date().toISOString())
      .limit(50);
    if (error) throw new Error(error.message);
    const due = (rows || []).filter((r) => r.source !== 'merchant' || Date.parse(r.expires_at) + MERCHANT_EXPIRY_GRACE_MS <= now());
    for (const r of due) {
      const { error: tErr } = await supabase.rpc('api_transition', { p_transaction_id: r.id, p_to_state: 'expired', p_detail: {} });
      // A payment that settled it in between wins: the move from accepted is refused.
      if (tErr) log.info(`[api-payments] ${r.id} not expired: ${short(tErr)}`);
    }
    return due.length;
  }

  /** One pass. Never throws. Returns whether it found receiver logs, expired a checkout or hit an error, for the pace. */
  async function tick() {
    found = 0;
    let expired = 0;
    // A failing step keeps the timer fast, as before the pace existed.
    let failed = false;
    try {
      const start = now();
      for (let i = 0; i < MAX_CALLS_PER_TICK && now() - start < TICK_BUDGET_MS; i += 1) {
        if (await scanOnce()) break;
      }
    } catch (err) {
      failed = true;
      log.warn(`[api-payments] scan: ${short(err)}`);
    }
    try {
      expired = await expire();
    } catch (err) {
      failed = true;
      log.warn(`[api-payments] expire: ${short(err)}`);
    }
    try {
      await recordCheckoutFees({ supabase, provider, chainKey: chain.id, env, log });
    } catch (err) {
      failed = true;
      log.warn(`[api-payments] checkout fees: ${short(err)}`);
    }
    return found > 0 || expired > 0 || failed;
  }

  return { tick, scanOnce, expire, recordLog, recordPayPageLog };
}

/** Started from the WhatsApp process only, like the payout worker. */
function startApiPaymentWatcher(deps) {
  const watcher = makePaymentWatcher(deps);
  const intervalMs = deps.intervalMs || INTERVAL_MS;
  const pace = createPace('payment-watcher', { fastMs: intervalMs, capMs: Math.max(IDLE_CAP_MS, intervalMs) });
  let running = false;
  const timer = setInterval(async () => {
    if (running || !pace.due()) return;
    running = true;
    try {
      pace.done(await watcher.tick());
    } finally {
      running = false;
      require('../heartbeat').markTick('payment-watcher');
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = { makePaymentWatcher, startApiPaymentWatcher, isRangeRefusal, MERCHANT_EXPIRY_GRACE_MS, RECEIVER, TOPIC };

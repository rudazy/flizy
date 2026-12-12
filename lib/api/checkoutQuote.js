/**
 * FlizyCheckoutReceiver for chat and the VPS: signed quotes, reading what it
 * paid, and the fee ledger for each checkout fee. The site's copy is
 * web/lib/checkoutQuote.ts; test/checkoutReceiver.test.js holds the two to the
 * same digest, signature and fee.
 *
 * The fee is the merchant fee, out of what the platform receives, capped at a
 * tenth of the amount as the contract requires; 0 with Flizy fees off.
 * CHECKOUT_QUOTE_SIGNER_KEY is the key the contract trusts: unset, quotes
 * cannot be signed; set to any other key, every use throws.
 *
 * A recorded checkout payment carries its fee (api_payment_receipts.fee_units).
 * recordCheckoutFees prices each one and writes its fee_ledger row (source
 * 'checkout', kind 'api_checkout'), then marks it done; one it cannot price
 * waits for the next run, so a fee is never lost to a price that could not be
 * read.
 */

const { ethers } = require('ethers');
const deployment = require('../../deployments/giwa-sepolia.json');
const fees = require('../fees');
const { activeFeeConfig } = require('../engine/sendFee');
const { quoteMerchantFee, priceMicroFor, feeDecimals, recordFee } = require('../feeQuote');

const CHECKOUT_RECEIVER = ethers.getAddress(deployment.checkoutReceiver.address);
const CHECKOUT_QUOTE_SIGNER = ethers.getAddress(deployment.checkoutReceiver.quoteSigner);
const QUOTE_TTL_SECONDS = 15 * 60;
const MAX_FEE_DIVISOR = BigInt(deployment.checkoutReceiver.maxFeeDivisor);

const QUOTE_DOMAIN = Object.freeze({
  name: deployment.checkoutReceiver.eip712.name,
  version: deployment.checkoutReceiver.eip712.version,
  chainId: Number(deployment.chainId),
  verifyingContract: CHECKOUT_RECEIVER,
});
const QUOTE_TYPES = Object.freeze({
  Quote: [
    { name: 'invoiceId', type: 'bytes32' },
    { name: 'payee', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'fee', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
});

const IFACE = new ethers.Interface([
  'function payNative((bytes32 invoiceId, address payee, address token, uint256 amount, uint256 fee, uint256 deadline) q, bytes signature) payable',
  'function payToken((bytes32 invoiceId, address payee, address token, uint256 amount, uint256 fee, uint256 deadline) q, bytes signature)',
  'event CheckoutPaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee)',
]);
const CHECKOUT_PAID_TOPIC = IFACE.getEvent('CheckoutPaid').topicHash;

/** The quote signing key, or null when it is not set. Throws when it is set to a key the contract does not trust. */
function quoteSigner(env = process.env) {
  const raw = String(env.CHECKOUT_QUOTE_SIGNER_KEY || '').trim();
  if (!raw) return null;
  let wallet;
  try {
    wallet = new ethers.Wallet(raw);
  } catch {
    throw new Error('CHECKOUT_QUOTE_SIGNER_KEY is not a private key');
  }
  if (wallet.address !== CHECKOUT_QUOTE_SIGNER) throw new Error('CHECKOUT_QUOTE_SIGNER_KEY is not the key FlizyCheckoutReceiver trusts');
  return wallet;
}

/** The fee capped at what the contract accepts. */
function capFee(feeUnits, amountUnits) {
  const most = BigInt(amountUnits) / MAX_FEE_DIVISOR;
  return BigInt(feeUnits) > most ? most : BigInt(feeUnits);
}

/** A fixed rate (basis points) of amountUnits, rounded up, capped. 0 bps is no fee. */
function fixedFeeUnits(amountUnits, bps) {
  if (!Number.isInteger(bps) || bps < 0 || bps > 1000) throw new Error('fixed fee rate out of range');
  const amt = BigInt(amountUnits);
  if (bps === 0 || amt <= 0n) return 0n;
  return capFee((amt * BigInt(bps) + 9999n) / 10000n, amt);
}

/**
 * The fee on a checkout payment of amountUnits: the merchant fee, capped; 0 with
 * fees off. A merchant request passes fixedBps, the rate fixed when it was made
 * (same rule as the site's checkoutFeeUnits). Throws when it cannot be priced.
 */
async function checkoutFeeUnits({ provider, asset, amountUnits, chainKey, env = process.env, fixedBps = null }) {
  if (fixedBps != null) return fixedFeeUnits(amountUnits, fixedBps);
  const cfg = activeFeeConfig(env);
  if (!cfg) return 0n;
  const quote = await quoteMerchantFee({ provider, asset, amountUnits: BigInt(amountUnits), chainKey, cfg });
  return quote ? capFee(BigInt(quote.feeUnits), BigInt(amountUnits)) : 0n;
}

/** Sign a quote for paying `amount` (fee included) to a checkout. Same output as the site's. */
async function signCheckoutQuote({ signer, invoiceId, payee, token, amount, fee, now = Date.now() }) {
  const amt = BigInt(amount);
  const f = BigInt(fee);
  if (amt <= 0n) throw new Error('quote amount must be positive');
  if (f < 0n || f > amt / MAX_FEE_DIVISOR) throw new Error('quote fee is over the cap');
  if (ethers.getBytes(invoiceId).length !== 32) throw new Error('invoice id must be 32 bytes');
  const value = {
    invoiceId: ethers.hexlify(ethers.getBytes(invoiceId)),
    payee: ethers.getAddress(payee),
    token: token ? ethers.getAddress(token) : ethers.ZeroAddress,
    amount: amt,
    fee: f,
    deadline: BigInt(Math.floor(now / 1000) + QUOTE_TTL_SECONDS),
  };
  const signature = await signer.signTypedData(QUOTE_DOMAIN, QUOTE_TYPES, value);
  return {
    receiver: CHECKOUT_RECEIVER,
    quote: {
      invoiceId: value.invoiceId,
      payee: value.payee,
      token: value.token,
      amount: value.amount.toString(),
      fee: value.fee.toString(),
      deadline: value.deadline.toString(),
    },
    signature,
  };
}

/** The call into the receiver for a signed quote. */
function payCallData(signed, native) {
  const q = signed.quote;
  const tuple = [q.invoiceId, q.payee, q.token, BigInt(q.amount), BigInt(q.fee), BigInt(q.deadline)];
  return IFACE.encodeFunctionData(native ? 'payNative' : 'payToken', [tuple, signed.signature]);
}

/** One CheckoutPaid log, or null for anything else. */
function parseCheckoutPaid(entry) {
  if (ethers.getAddress(entry.address) !== CHECKOUT_RECEIVER || entry.topics[0] !== CHECKOUT_PAID_TOPIC) return null;
  let parsed;
  try {
    parsed = IFACE.parseLog({ topics: [...entry.topics], data: entry.data });
  } catch {
    return null;
  }
  if (!parsed) return null;
  const [invoiceId, payer, payee, token, amount, fee] = parsed.args;
  return { invoiceId: String(invoiceId).toLowerCase(), payer, payee, token, amount, fee };
}

/**
 * Write the fee_ledger row of each recorded checkout fee not written yet, at
 * most `limit`, oldest first. Returns how many were written. A fee that cannot
 * be priced is left for the next run.
 */
async function recordCheckoutFees({ supabase, provider, chainKey, env = process.env, limit = 20, log = console }) {
  const { data: receipts, error } = await supabase
    .from('api_payment_receipts')
    .select('id, transaction_id, tx_hash, fee_units, created_at')
    .gt('fee_units', 0)
    .is('fee_recorded_at', null)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);
  let written = 0;
  for (const r of receipts || []) {
    try {
      const { data: tx, error: txErr } = await supabase.from('api_transactions').select('asset, platform_id').eq('id', r.transaction_id).maybeSingle();
      if (txErr || !tx) throw new Error(txErr ? txErr.message : 'payment missing');
      const { data: plat, error: pErr } = await supabase.from('api_platforms').select('account_id').eq('id', tx.platform_id).maybeSingle();
      if (pErr) throw new Error(pErr.message);
      const cfg = fees.feeConfig(env);
      const asset = String(tx.asset);
      const decimals = feeDecimals(asset);
      const feeUnits = BigInt(String(r.fee_units));
      const { priceMicro, source } = await priceMicroFor(asset, { provider, cfg, chainKey });
      const feeMicro = fees.unitsToUsdMicro(feeUnits, priceMicro, decimals);
      await recordFee({
        supabase,
        sourceKind: 'checkout',
        sourceId: r.id,
        accountId: plat ? plat.account_id : null,
        txHash: r.tx_hash,
        cfg,
        quote: {
          kind: 'api_checkout',
          asset,
          decimals,
          feeUnits: feeUnits.toString(),
          feeMicro: feeMicro.toString(),
          tierMicro: null,
          gasEstMicro: null,
          absorbMicro: '0',
          gasOverTier: false,
          priceMicro: priceMicro.toString(),
          priceSource: source,
          pricedAt: new Date().toISOString(),
        },
      });
      const { error: upErr } = await supabase.from('api_payment_receipts').update({ fee_recorded_at: new Date().toISOString() }).eq('id', r.id);
      if (upErr) throw new Error(upErr.message);
      written += 1;
    } catch (err) {
      log.warn(`[api-payments] checkout fee ${r.id} waits: ${String(err && err.message ? err.message : err).slice(0, 160)}`);
    }
  }
  return written;
}

module.exports = {
  CHECKOUT_RECEIVER,
  CHECKOUT_QUOTE_SIGNER,
  CHECKOUT_PAID_TOPIC,
  QUOTE_DOMAIN,
  QUOTE_TYPES,
  QUOTE_TTL_SECONDS,
  quoteSigner,
  capFee,
  fixedFeeUnits,
  checkoutFeeUnits,
  signCheckoutQuote,
  payCallData,
  parseCheckoutPaid,
  recordCheckoutFees,
};

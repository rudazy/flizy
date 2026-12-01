/**
 * The fee on a Flizy Pay API payout (lib/api/payoutWorker.js).
 *
 * Each payout says who pays it (api_transactions.fee_payer, set by the API
 * request's fee_payer):
 *
 *   recipient  the default: out of the amount. The platform's wallet sends the
 *              amount; the person gets the amount less the fee.
 *   platform   on top. The person gets the full amount; the platform's wallet
 *              sends the amount plus the fee.
 *
 * Either way it is paid in the payout's asset, to the treasury, in the same
 * redeem as the payout through the platform's allowance. Each platform has a
 * mode, set only by Flizy (scripts/api-platform.mjs):
 *
 *   tier   the person-to-person fee tiers (lib/fees.js), the default
 *   bps    api_platforms.fee_bps of each payout, rounded up
 *   none   no fee
 *
 * Only with FEES_ENABLED. The ledger row is kind 'api_payout'. A payout whose
 * fee cannot be worked out waits and is tried again; nothing is sent without
 * its fee. One whose fee would leave the person nothing fails.
 */

const { ethers } = require('ethers');
const fees = require('../fees');
const { activeFeeConfig } = require('../engine/sendFee');
const { quoteP2pFee, priceMicroFor, feeDecimals } = require('../feeQuote');
const { publicErrorMessage } = require('../sanitize');

const MODES = Object.freeze(['tier', 'bps', 'none']);
/** Same list as web/lib/apiPayouts.ts FEE_PAYERS. */
const FEE_PAYERS = Object.freeze(['recipient', 'platform']);

/** The bps fee on amountUnits, priced for the ledger, or null when it rounds to 0. */
async function quoteBpsFee({ provider, asset, amountUnits, bps, chainKey, cfg, now = Date.now() }) {
  const decimals = feeDecimals(asset);
  const feeUnits = fees.merchantFeeUnits(BigInt(amountUnits), { merchantBps: bps });
  if (feeUnits === 0n) return null;
  const { priceMicro, source } = await priceMicroFor(asset, { provider, cfg, chainKey });
  const feeMicro = fees.unitsToUsdMicro(feeUnits, priceMicro, decimals);
  return {
    kind: 'api_payout',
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
    pricedAt: new Date(now).toISOString(),
    feeText: fees.centsText(feeMicro),
  };
}

/**
 * The fee a payout carries, in the shape a plan holds (lib/engine/sendFee.js
 * attachSendFee): { ok: true, fee } with fee null when none applies,
 * { ok: false, reason } when it cannot be worked out right now, or
 * { ok: false, code: 'amount_below_fee' } when the recipient pays and the fee
 * is the whole amount or more, which no retry changes. A payer it does not
 * know is charged as the platform, the older rule.
 * @param {{ platform: { payout_fee_mode?: string, fee_bps?: number }, asset: string, amountUnits: bigint,
 *   payer?: string, supabase: object, provider: object, chainKey: string, env?: object, log?: object }} p
 */
async function payoutFee({ platform, asset, amountUnits, payer = 'platform', supabase, provider, chainKey, env = process.env, log = console }) {
  let cfg;
  try {
    cfg = activeFeeConfig(env);
  } catch (err) {
    log.warn(`[api-payout] fee settings refused: ${publicErrorMessage(err)}`);
    return { ok: false, reason: 'fee settings unreadable' };
  }
  // On, the settings always name a treasury (lib/fees.js refuses them without one).
  if (!cfg) return { ok: true, fee: null };
  const mode = MODES.includes(platform.payout_fee_mode) ? platform.payout_fee_mode : 'tier';
  if (mode === 'none') return { ok: true, fee: null };

  let quote;
  try {
    if (mode === 'bps') {
      quote = await quoteBpsFee({ provider, asset, amountUnits, bps: Number(platform.fee_bps) || 0, chainKey, cfg });
    } else {
      quote = { ...(await quoteP2pFee({ supabase, provider, asset, amountUnits, chainKey, cfg, log })), kind: 'api_payout' };
    }
  } catch (err) {
    log.warn(`[api-payout] fee quote failed: ${publicErrorMessage(err)}`);
    return { ok: false, reason: 'fee unavailable' };
  }
  if (!quote) return { ok: true, fee: null };

  const decimals = quote.decimals;
  const feeUnits = BigInt(quote.feeUnits);
  const amount = BigInt(amountUnits);
  const fromAmount = payer === 'recipient';
  if (fromAmount && feeUnits >= amount) return { ok: false, code: 'amount_below_fee' };
  // What the person gets, and what leaves the platform's wallet.
  const sendUnits = fromAmount ? amount - feeUnits : amount;
  const totalUnits = sendUnits + feeUnits;
  return {
    ok: true,
    fee: {
      ...quote,
      treasury: cfg.treasury,
      sendUnits: sendUnits.toString(),
      totalUnits: totalUnits.toString(),
      feeHuman: ethers.formatUnits(feeUnits, decimals),
      sendHuman: ethers.formatUnits(sendUnits, decimals),
      totalHuman: ethers.formatUnits(totalUnits, decimals),
      requestedHuman: ethers.formatUnits(amount, decimals),
      feeFromAmount: fromAmount,
    },
  };
}

module.exports = { MODES, FEE_PAYERS, payoutFee, quoteBpsFee };

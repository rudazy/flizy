import { centsText, type FeeConfig } from './fees.ts';
import { activeFeeConfig } from './feeQuote.ts';

/**
 * The fee on each payout, in words for the Developers page (the rules are
 * lib/api/payoutFee.js). The recipient pays it out of the amount unless the
 * payout sets fee_payer to platform.
 */
export function payoutFeeText(mode: string, feeBps: number, env: Record<string, string | undefined> = process.env): string {
  let cfg: FeeConfig | null;
  try {
    cfg = activeFeeConfig(env);
  } catch {
    cfg = null;
  }
  if (!cfg) return 'None while Flizy fees are off';
  if (mode === 'none') return 'None';
  if (mode === 'bps') return `${(Number(feeBps) / 100).toFixed(2).replace(/\.?0+$/, '')}% of each payout, paid by the recipient unless you choose to pay it`;
  const step = (micro: bigint) => centsText(micro);
  return `${step(cfg.p2pBase)} per payout up to ${step(cfg.p2pStepSize)}, plus ${step(cfg.p2pStep)} per started ${step(cfg.p2pStepSize)}, paid by the recipient unless you choose to pay it`;
}

/**
 * The fee on each checkout payment, in words for the Developers page: the
 * merchant fee, out of what the platform receives, never more than a tenth of
 * a payment (the rules are web/lib/checkoutQuote.ts).
 */
export function checkoutFeeText(env: Record<string, string | undefined> = process.env): string {
  let cfg: FeeConfig | null;
  try {
    cfg = activeFeeConfig(env);
  } catch {
    cfg = null;
  }
  if (!cfg) return 'None while Flizy fees are off';
  if (cfg.merchantBps === 0 && cfg.merchantMin === 0n) return 'None';
  const rate = `${(cfg.merchantBps / 100).toFixed(2).replace(/\.?0+$/, '')}% of each payment`;
  const least = cfg.merchantMin > 0n ? `, at least ${centsText(cfg.merchantMin)}` : '';
  return `${rate}${least}, out of what you receive`;
}

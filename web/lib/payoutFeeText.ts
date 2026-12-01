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

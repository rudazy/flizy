/**
 * Minimum amounts for adding and removing liquidity.
 *
 * The router reverts when the pool would give back less than these, which is
 * what bounds a liquidity change against a pool that moves between the quote
 * and the transaction. The default is 2% (200 basis points), the figure this
 * route has always used; a request may ask for a different slippage inside the
 * same 0.1% to 5% range swaps accept (parseSlippageBps in swapGate.ts).
 *
 * At the default these give exactly the minimums the route computed before
 * they moved here: amount - amount / 50 when adding, and 98% of the position's
 * share when removing.
 */

import { parseSlippageBps } from './swapGate.ts';

export const LIQUIDITY_DEFAULT_SLIPPAGE_BPS = 200;

const BPS = 10_000n;

/**
 * The slippage for one request: the default when none is given, otherwise a
 * value parseSlippageBps accepts. Throws RangeError outside 0.1% to 5%.
 */
export function liquiditySlippageBps(raw: unknown): number {
  const bps = parseSlippageBps(raw);
  return bps === undefined ? LIQUIDITY_DEFAULT_SLIPPAGE_BPS : bps;
}

/** The least the router may accept for an amount the user is adding. */
export function addMinimum(amount: bigint, slippageBps: number): bigint {
  return amount - (amount * BigInt(slippageBps)) / BPS;
}

/**
 * The least the router may return when burning `liquidityWei` of a position:
 * the position's share of each reserve, less the slippage.
 */
export function removeMinimums(
  position: { lpBalance: bigint; ethShareWei: bigint; tokenShareWei: bigint },
  liquidityWei: bigint,
  slippageBps: number
): { ethMin: bigint; tokenMin: bigint } {
  if (position.lpBalance <= 0n) return { ethMin: 0n, tokenMin: 0n };
  const keep = BPS - BigInt(slippageBps);
  const den = position.lpBalance * BPS;
  return {
    ethMin: (position.ethShareWei * liquidityWei * keep) / den,
    tokenMin: (position.tokenShareWei * liquidityWei * keep) / den,
  };
}

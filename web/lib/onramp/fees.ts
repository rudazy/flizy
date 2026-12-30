/**
 * Flizy's on-ramp fee, from the tiers in fiat_fee_configs.
 *
 * Every tier defaults to 0 bps and 0 fixed, and a tier only counts once it is
 * enabled, so with nothing configured the Flizy fee is 0. The provider's own
 * fees are separate lines on its quote and are never computed here.
 *
 * Amounts are bigint minor units. A percentage rounds half up to the nearest
 * minor unit. A tier covers min_minor to max_minor inclusive (no max: no upper
 * end). A provider's own tier wins over an any-provider tier; two tiers that
 * both match at the same level are a configuration mistake, and the fee
 * refuses to guess (FeeConfigError) rather than pick one.
 *
 * No imports, so node --test loads this file directly.
 */

export type FeeTier = {
  /** Null applies to every provider. */
  provider: string | null;
  fiatCurrency: string;
  minMinor: bigint;
  maxMinor: bigint | null;
  bps: number;
  fixedMinor: bigint;
  enabled: boolean;
};

export class FeeConfigError extends Error {}

/** A fee_configs row as Supabase returns it. */
export function feeTierFromRow(row: {
  provider: string | null;
  fiat_currency: string;
  min_minor: string | number;
  max_minor: string | number | null;
  flizy_fee_bps: number;
  flizy_fee_fixed_minor: string | number;
  enabled: boolean;
}): FeeTier {
  return {
    provider: row.provider,
    fiatCurrency: row.fiat_currency,
    minMinor: BigInt(row.min_minor),
    maxMinor: row.max_minor == null ? null : BigInt(row.max_minor),
    bps: Number(row.flizy_fee_bps),
    fixedMinor: BigInt(row.flizy_fee_fixed_minor),
    enabled: Boolean(row.enabled),
  };
}

function covers(tier: FeeTier, amountMinor: bigint): boolean {
  return amountMinor >= tier.minMinor && (tier.maxMinor == null || amountMinor <= tier.maxMinor);
}

/** The Flizy fee on an amount, in the same minor units. 0 when no enabled tier applies. */
export function flizyFeeMinor(amountMinor: bigint, fiatCurrency: string, provider: string, tiers: FeeTier[]): bigint {
  if (amountMinor <= 0n) throw new FeeConfigError('amount must be positive');
  const live = tiers.filter((t) => t.enabled && t.fiatCurrency === fiatCurrency && covers(t, amountMinor));
  const own = live.filter((t) => t.provider === provider);
  const any = live.filter((t) => t.provider == null);
  const pick = own.length ? own : any;
  if (pick.length === 0) return 0n;
  if (pick.length > 1) throw new FeeConfigError(`${pick.length} fee tiers match ${amountMinor} ${fiatCurrency} for ${provider}`);
  const tier = pick[0];
  if (!Number.isInteger(tier.bps) || tier.bps < 0 || tier.bps > 10000) throw new FeeConfigError('bps out of range');
  if (tier.fixedMinor < 0n) throw new FeeConfigError('fixed fee is negative');
  const percent = (amountMinor * BigInt(tier.bps) + 5000n) / 10000n;
  return percent + tier.fixedMinor;
}

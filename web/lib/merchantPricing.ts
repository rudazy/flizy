import type { SupabaseClient } from '@supabase/supabase-js';
import { activeFeeConfig } from './feeQuote.ts';
import { referralExtraUnits, referredCounts, type ReferredCounts } from './merchantReferrals.ts';

/**
 * Merchant Mode pricing (slice 8). The merchant fee of a request is decided
 * once, when it is made, and fixed on it (api_transactions.merchant_fee_bps):
 *
 *   fees_off   Flizy fees are off (FEES_ENABLED): no fee
 *   pilot      the business is in the pilot (accounts.merchant_pilot_until is
 *              later than now): no fee
 *   allowance  the request fits what is left of the business's free volume
 *              this calendar month (UTC): MERCHANT_FREE_MONTHLY_USD, plus the
 *              extra its merchant referrals earned (web/lib/merchantReferrals.ts)
 *   fee        otherwise MERCHANT_FEE_BPS, or FEE_MERCHANT_BPS when unset
 *
 * The customer never pays a Flizy fee on a request: the fee comes out of what
 * the business receives. The reason is kept on the request
 * (api_transactions.merchant_fee_reason). The free volume used this month is
 * every not cancelled request made this month for the 'allowance' reason, in
 * tUSD (one dollar each): a pilot or a spell with fees off never uses it up. A
 * request that does not fit whole pays the fee on all of it.
 *
 * Settings (server only, Vercel; all optional, defaults change nothing):
 *   MERCHANT_FREE_MONTHLY_USD             free volume a month; 0 = none
 *   MERCHANT_FEE_BPS                      the merchant fee; default FEE_MERCHANT_BPS
 *   MERCHANT_GAS_DAILY_CAP_USD            sponsored gas for every merchant's
 *                                         customers, a day; 0 = no sponsoring
 *   MERCHANT_GAS_PER_MERCHANT_DAILY_USD   the same, for one business's customers
 * The gas settings are read by the gas top-up (web/lib/gasTopup.ts,
 * lib/gasTopup.js), which sponsors only fee-free merchant requests.
 */

type Env = Record<string, string | undefined>;
type Db = SupabaseClient;

export type FeeReason = 'fees_off' | 'pilot' | 'allowance' | 'fee';

const TUSD_DECIMALS = 6n;
const MICRO_PER_USD = 10n ** TUSD_DECIMALS;

function usdSetting(env: Env, key: string): bigint {
  const raw = String(env[key] ?? '').trim();
  if (!raw) return 0n;
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) throw new Error(`${key} must be a dollar amount`);
  const [w, f = ''] = raw.split('.');
  return BigInt(w) * MICRO_PER_USD + BigInt((f + '000000').slice(0, 6));
}

export type MerchantPricing = Readonly<{
  /** Free volume a month, in tUSD base units (one dollar = 1,000,000). */
  freeMonthlyUnits: bigint;
  /** The merchant fee, in basis points, when no exemption applies. */
  feeBps: number;
  /** Flizy fees are on at all. */
  feesOn: boolean;
}>;

export function merchantPricing(env: Env = process.env): MerchantPricing {
  const cfg = activeFeeConfig(env);
  const raw = String(env.MERCHANT_FEE_BPS ?? '').trim();
  let feeBps = cfg ? cfg.merchantBps : 0;
  if (raw) {
    if (!/^\d{1,4}$/.test(raw) || Number(raw) > 1000) throw new Error('MERCHANT_FEE_BPS must be 0 to 1000');
    feeBps = Number(raw);
  }
  return Object.freeze({ freeMonthlyUnits: usdSetting(env, 'MERCHANT_FREE_MONTHLY_USD'), feeBps, feesOn: Boolean(cfg) });
}

/** The first moment of this calendar month, UTC. */
export function monthStart(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

/** The business's pilot end, when it is still in the pilot. */
async function pilotUntil(db: Db, accountId: string, now: number): Promise<string | null> {
  const { data, error } = await db.from('accounts').select('merchant_pilot_until').eq('id', accountId).maybeSingle();
  if (error) throw new Error(error.message);
  const until = (data as { merchant_pilot_until?: string | null } | null)?.merchant_pilot_until ?? null;
  return until && Date.parse(until) > now ? until : null;
}

/** Free volume used this month: not cancelled requests made this month inside the allowance. */
export async function freeUsedThisMonth(db: Db, platformId: string | null, now: number): Promise<bigint> {
  if (!platformId) return 0n;
  const { data, error } = await db
    .from('api_transactions')
    .select('amount, asset, state')
    .eq('platform_id', platformId)
    .eq('source', 'merchant')
    .eq('merchant_fee_reason', 'allowance')
    .gte('created_at', monthStart(now))
    .limit(10_000);
  if (error) throw new Error(error.message);
  let used = 0n;
  for (const r of (data || []) as Array<{ amount: string; asset: string; state: string }>) {
    if (r.state === 'cancelled' || r.asset !== 'TUSD') continue;
    used += BigInt(r.amount);
  }
  return used;
}

export type FeeDecision = { bps: number; reason: FeeReason };

/** The fee for a new request of amountUnits (tUSD), fixed on it when it is made. */
export async function merchantFeeFor(db: Db, accountId: string, platformId: string | null, amountUnits: bigint, now: number = Date.now(), env: Env = process.env): Promise<FeeDecision> {
  const p = merchantPricing(env);
  if (!p.feesOn) return { bps: 0, reason: 'fees_off' };
  if (await pilotUntil(db, accountId, now)) return { bps: 0, reason: 'pilot' };
  const free = p.freeMonthlyUnits + (await referralExtraUnits(db, accountId, now, env));
  if (free > 0n && (await freeUsedThisMonth(db, platformId, now)) + amountUnits <= free) {
    return { bps: 0, reason: 'allowance' };
  }
  return { bps: p.feeBps, reason: 'fee' };
}

export type PricingStatus = {
  feesOn: boolean;
  feeBps: number;
  pilotUntil: string | null;
  /** Free volume this month, in tUSD, as decimals (referral extra included); null when there is none. */
  allowance: { used: string; total: string } | null;
  /** Businesses that joined through this account's invite link, and how many qualified. */
  referred: ReferredCounts;
};

function tusd(units: bigint): string {
  const whole = units / MICRO_PER_USD;
  const frac = (units % MICRO_PER_USD).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** What the hub tells the business about its pricing right now. */
export async function pricingStatus(db: Db, accountId: string, platformId: string | null, now: number = Date.now(), env: Env = process.env): Promise<PricingStatus> {
  const p = merchantPricing(env);
  const until = await pilotUntil(db, accountId, now);
  const free = p.freeMonthlyUnits + (await referralExtraUnits(db, accountId, now, env));
  const allowance = free > 0n ? { used: tusd(await freeUsedThisMonth(db, platformId, now)), total: tusd(free) } : null;
  return { feesOn: p.feesOn, feeBps: p.feeBps, pilotUntil: until, allowance, referred: await referredCounts(db, accountId) };
}

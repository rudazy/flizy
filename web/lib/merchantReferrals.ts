import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Merchant referrals, read side (Merchant Mode). Qualification and the
 * records are written by the bot (lib/merchantReferral.js, table
 * merchant_referrals); here the site reads them:
 *
 *   referralExtraUnits  extra free volume this month for a referrer: the sum
 *                       of its grants whose window covers this month (UTC),
 *                       at most MERCHANT_REFERRAL_ALLOWANCE_CAP_USD when set
 *   referredCounts      businesses that joined through its invite link, and
 *                       how many of them qualified, for the hub
 *
 * Testnet: points only, no value.
 */

type Env = Record<string, string | undefined>;
type Db = SupabaseClient;

const MICRO_PER_USD = 1_000_000n;
const IN_CHUNK = 200;

/** MERCHANT_REFERRAL_ALLOWANCE_CAP_USD in tUSD base units, or null when unset (no cap). */
export function referralCapUnits(env: Env = process.env): bigint | null {
  const raw = String(env.MERCHANT_REFERRAL_ALLOWANCE_CAP_USD ?? '').trim();
  if (!raw) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) throw new Error('MERCHANT_REFERRAL_ALLOWANCE_CAP_USD must be a dollar amount');
  const [w, f = ''] = raw.split('.');
  return BigInt(w) * MICRO_PER_USD + BigInt((f + '000000').slice(0, 6));
}

/** This calendar month (UTC) as YYYY-MM-01. */
function thisMonth(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/** Extra free volume this month for a referrer, in tUSD base units. Throws on a read error. */
export async function referralExtraUnits(db: Db, accountId: string, now: number = Date.now(), env: Env = process.env): Promise<bigint> {
  const month = thisMonth(now);
  const { data, error } = await db
    .from('merchant_referrals')
    .select('allowance_usd_micro, reward_from, reward_until')
    .eq('referrer_account_id', accountId)
    .lte('reward_from', month)
    .gt('reward_until', month)
    .limit(1000);
  if (error) throw new Error(error.message);
  let extra = 0n;
  for (const r of (data || []) as Array<{ allowance_usd_micro: string | number }>) extra += BigInt(r.allowance_usd_micro);
  const cap = referralCapUnits(env);
  return cap !== null && extra > cap ? cap : extra;
}

export type ReferredCounts = { joined: number; qualified: number };

/** Businesses that joined through this account's invite link, and how many qualified. Throws on a read error. */
export async function referredCounts(db: Db, accountId: string): Promise<ReferredCounts> {
  const { data: attrs, error } = await db.from('invite_attributions').select('invitee_account_id').eq('inviter_account_id', accountId).limit(5000);
  if (error) throw new Error(error.message);
  const invitees = [...new Set(((attrs || []) as Array<{ invitee_account_id: string }>).map((a) => String(a.invitee_account_id)))];
  let joined = 0;
  for (let i = 0; i < invitees.length; i += IN_CHUNK) {
    const { data, error: bErr } = await db.from('accounts').select('id').eq('is_business', true).in('id', invitees.slice(i, i + IN_CHUNK));
    if (bErr) throw new Error(bErr.message);
    joined += (data || []).length;
  }
  const { data: q, error: qErr } = await db.from('merchant_referrals').select('merchant_account_id').eq('referrer_account_id', accountId).limit(5000);
  if (qErr) throw new Error(qErr.message);
  return { joined, qualified: (q || []).length };
}

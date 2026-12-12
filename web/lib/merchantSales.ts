import { formatUnits } from 'ethers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PAYOUT_ASSETS } from './apiPayouts.ts';
import { REQUEST_COLUMNS, merchantPlatform, requestView, type RequestRow, type RequestStatus, type RequestView } from './merchantRequests.ts';

/**
 * The business's sales overview (Merchant Mode slice 7), on /dashboard/business.
 * Read from its merchant requests (api_transactions, source 'merchant') over a
 * window, not from a ledger of its own: what each request received and the fee
 * recorded on it are the figures.
 *
 *   received  what customers paid toward requests made in the window, less the
 *             business fee: what reached the business (partly paid ones too)
 *   fees      the business fee kept on those payments
 *   counts    requests by status: paid, pending (partly paid included),
 *             expired, cancelled, failed
 *
 * The window is by when a request was made. At most SALES_MAX requests are
 * read; the answer says when there were more, so a total is never silently
 * short. Only the signed-in business's own requests.
 */

export const SALES_WINDOWS = [7, 30, 90] as const;
export type SalesWindow = (typeof SALES_WINDOWS)[number];
export const SALES_MAX = 1000;
export const SALES_FILTERS = ['all', 'paid', 'pending'] as const;
export type SalesFilter = (typeof SALES_FILTERS)[number];

export type SalesOverview = {
  days: SalesWindow;
  assetLabel: string;
  received: string;
  fees: string;
  counts: { paid: number; pending: number; expired: number; cancelled: number; failed: number };
  /** True when the window held more than SALES_MAX requests: the figures cover the newest ones. */
  truncated: boolean;
  /** The newest requests matching the filter, at most 50. */
  requests: RequestView[];
};

type Db = SupabaseClient;

function inFilter(status: RequestStatus, filter: SalesFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'paid') return status === 'paid';
  return status === 'pending' || status === 'partly_paid' || status === 'processing';
}

export async function salesOverview(
  db: Db,
  accountId: string,
  opts: { days: SalesWindow; filter: SalesFilter },
  now: number = Date.now()
): Promise<SalesOverview> {
  const empty: SalesOverview = {
    days: opts.days,
    assetLabel: PAYOUT_ASSETS.TUSD.label,
    received: '0',
    fees: '0',
    counts: { paid: 0, pending: 0, expired: 0, cancelled: 0, failed: 0 },
    truncated: false,
    requests: [],
  };
  const platform = await merchantPlatform(db, accountId, { create: false });
  if (!platform) return empty;
  const since = new Date(now - opts.days * 24 * 3600 * 1000).toISOString();
  const { data, error } = await db
    .from('api_transactions')
    .select(REQUEST_COLUMNS)
    .eq('platform_id', platform.id)
    .eq('source', 'merchant')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(SALES_MAX + 1);
  if (error) throw new Error(error.message);
  const rows = (data || []) as RequestRow[];
  const truncated = rows.length > SALES_MAX;
  const kept = rows.slice(0, SALES_MAX);

  let gross = 0n;
  let fees = 0n;
  const counts = { ...empty.counts };
  const views: RequestView[] = [];
  for (const row of kept) {
    // Requests are in tUSD; anything else is left out of the sums rather than mixed in.
    if (row.asset !== 'TUSD') continue;
    const v = requestView(row, now);
    gross += BigInt(String(row.received_units ?? 0));
    fees += row.fee_amount && /^[0-9]+$/.test(row.fee_amount) ? BigInt(row.fee_amount) : 0n;
    if (v.status === 'paid') counts.paid += 1;
    else if (v.status === 'pending' || v.status === 'partly_paid' || v.status === 'processing') counts.pending += 1;
    else if (v.status === 'expired') counts.expired += 1;
    else if (v.status === 'cancelled') counts.cancelled += 1;
    else counts.failed += 1;
    if (views.length < 50 && inFilter(v.status, opts.filter)) views.push(v);
  }
  const decimals = PAYOUT_ASSETS.TUSD.decimals;
  const net = gross > fees ? gross - fees : 0n;
  const show = (u: bigint) => {
    const s = formatUnits(u, decimals);
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
  };
  return { ...empty, received: show(net), fees: show(fees), counts, truncated, requests: views };
}

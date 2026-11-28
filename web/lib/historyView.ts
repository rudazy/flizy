/**
 * How History draws a row: its filter, title, status pill and day group.
 * Pure (no React, no fetch), so test/historyView.test.js loads it directly and
 * the Wallet slide and the History tab, which share ActivityPanels, agree.
 *
 * Each label has a message key (lib/i18n/wallet.ts): the screen shows the key
 * in the reader's language, and the English label here is that key's English.
 */

import type { ActivityItem, TransferRow } from './dashboardTypes';
import { t, type MessageKey } from './i18n/messages.ts';

export type HistoryFilter = 'all' | 'send' | 'receive' | 'swap' | 'claim' | 'nft';

export const HISTORY_FILTER_KEY: Record<HistoryFilter, MessageKey> = {
  all: 'history.filter.all',
  send: 'history.filter.send',
  receive: 'history.filter.receive',
  swap: 'history.filter.swap',
  claim: 'history.filter.claim',
  nft: 'history.filter.nft',
};

export const HISTORY_FILTERS: Array<{ id: HistoryFilter; label: string }> = (
  ['all', 'send', 'receive', 'swap', 'claim', 'nft'] as const
).map((id) => ({ id, label: t('en', HISTORY_FILTER_KEY[id]) }));

/** The row's filter. Older responses without a category fall back to the row type. */
export function categoryOf(row: ActivityItem): Exclude<HistoryFilter, 'all'> {
  if (row.category) return row.category;
  if (row.type === 'swap') return 'swap';
  if (row.type === 'claim') return 'claim';
  if (row.type === 'receive') return 'receive';
  return 'send';
}

export function matchesFilter(row: ActivityItem, filter: HistoryFilter): boolean {
  return filter === 'all' || categoryOf(row) === filter;
}

export type Tone = 'good' | 'pending' | 'bad' | 'neutral';

/** The pill's key and tone. A status it does not know has no key: the screen shows it as written. */
export function statusPillKey(status: string): { key: MessageKey | null; tone: Tone } {
  const s = String(status || '').toLowerCase();
  if (['confirmed', 'success', 'succeeded', 'completed', 'complete', 'sent'].includes(s)) return { key: 'history.status.confirmed', tone: 'good' };
  if (s === 'claimed') return { key: 'history.status.claimed', tone: 'good' };
  if (['pending', 'processing', 'held', 'submitted', 'queued'].includes(s)) return { key: 'history.status.pending', tone: 'pending' };
  if (['failed', 'error', 'reverted'].includes(s)) return { key: 'history.status.failed', tone: 'bad' };
  if (s === 'cancelled' || s === 'canceled' || s === 'refunded') return { key: 'history.status.refunded', tone: 'neutral' };
  if (s === 'expired') return { key: 'history.status.expired', tone: 'neutral' };
  return { key: s ? null : 'history.status.unknown', tone: 'neutral' };
}

/** The pill on the right: words a person reads, with a tone. */
export function statusPill(status: string): { label: string; tone: Tone } {
  const { key, tone } = statusPillKey(status);
  const s = String(status || '').toLowerCase();
  return { label: key ? t('en', key) : s[0].toUpperCase() + s.slice(1), tone };
}

/** A sent claim's status, as lib/claimEvents.js claimStatusLabel words it, to its key. */
const CLAIM_STATUS_KEY: Record<string, MessageKey> = {
  Claimed: 'history.status.claimed',
  Refunded: 'history.status.refunded',
  Expired: 'history.status.expired',
  Cancelled: 'history.status.cancelled',
  Processing: 'history.status.processing',
  'Link opened': 'history.status.linkOpened',
  'Recipient notified': 'history.status.notified',
  'Link shared': 'history.status.linkShared',
  Waiting: 'history.status.waiting',
};

export function claimStatusKey(label: string): MessageKey | null {
  return CLAIM_STATUS_KEY[label] ?? null;
}

/**
 * One line of a sent claim's timeline, as lib/claimEvents.js eventLabel words
 * it, to its key and values. A line it does not know has no key.
 */
export function claimStepKey(label: string): { key: MessageKey; vars?: Record<string, string> } | null {
  const fixed: Record<string, MessageKey> = {
    Sent: 'history.step.sent',
    'Recipient notified by email': 'history.step.notifiedEmail',
    'Claim link shared': 'history.step.shared',
    'Link opened': 'history.status.linkOpened',
    Claimed: 'history.status.claimed',
    Cancelled: 'history.status.cancelled',
    Expired: 'history.status.expired',
    'Refunded to you': 'history.step.refunded',
  };
  if (fixed[label]) return { key: fixed[label] };
  const on = /^Recipient notified on (.+)$/.exec(label);
  if (on) return { key: 'history.step.notifiedOn', vars: { where: on[1] } };
  const to = /^Claim link shared to (.+)$/.exec(label);
  if (to) return { key: 'history.step.sharedTo', vars: { where: to[1] } };
  const confirmed = /^Recipient confirmed on (.+)$/.exec(label);
  if (confirmed) return { key: 'history.step.confirmedOn', vars: { where: confirmed[1] } };
  return null;
}

/**
 * NFT rows are titled from the label the marketplace and mint routes log
 * (web/app/api/market/[action]/route.ts, web/app/api/mints/). The more
 * specific prefixes come first: "Cancel offer" before "Offer".
 */
const NFT_TITLES: Array<[RegExp, MessageKey]> = [
  [/^Cancel offer/, 'history.title.offerCancelled'],
  [/^Cancel listing/, 'history.title.listingCancelled'],
  [/^Mint /, 'history.title.nftMint'],
  [/^Buy /, 'history.title.nftBought'],
  [/^Sell /, 'history.title.nftSold'],
  [/^Offer /, 'history.title.nftOffer'],
  [/^List /, 'history.title.nftListed'],
  [/^Withdraw /, 'history.title.proceeds'],
  [/^Set .* royalty/, 'history.title.royalty'],
  [/^Set up mint/, 'history.title.mintSetUp'],
  [/^Publish allowlist/, 'history.title.allowlist'],
  [/^Pause mint/, 'history.title.mintPaused'],
  [/^Resume mint/, 'history.title.mintResumed'],
  [/^Create collection/, 'history.title.collection'],
];

/** The key of a row's title. */
export function rowTitleKey(row: ActivityItem): MessageKey {
  const cat = categoryOf(row);
  if (cat === 'nft') return NFT_TITLES.find(([re]) => re.test(row.label))?.[1] ?? 'history.title.nft';
  if (cat === 'swap') return 'history.title.swap';
  if (row.type === 'withdraw') return 'history.title.withdraw';
  if (row.type === 'claim') return 'history.title.claim';
  if (row.direction === 'in') return String(row.status).toLowerCase() === 'cancelled' ? 'history.title.refund' : 'history.title.received';
  return 'history.title.sent';
}

/** "Received", "Sent", "Swap", "Claim", "NFT Offer", "Withdraw", "Refund". */
export function rowTitle(row: ActivityItem): string {
  return t('en', rowTitleKey(row));
}

export const DAY_KEY: Record<DayGroup['key'], MessageKey> = {
  today: 'history.day.today',
  yesterday: 'history.day.yesterday',
  earlier: 'history.day.earlier',
};

export type DayGroup = { key: 'today' | 'yesterday' | 'earlier'; label: string; rows: ActivityItem[] };

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Today, Yesterday and Earlier, by the viewer's local calendar day, newest first inside each. */
export function groupByDay(rows: ActivityItem[], nowMs = Date.now()): DayGroup[] {
  const today = dayStart(nowMs);
  const yesterday = today - 86_400_000;
  const groups: DayGroup[] = [
    { key: 'today', label: t('en', DAY_KEY.today), rows: [] },
    { key: 'yesterday', label: t('en', DAY_KEY.yesterday), rows: [] },
    { key: 'earlier', label: t('en', DAY_KEY.earlier), rows: [] },
  ];
  const sorted = [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  for (const row of sorted) {
    const t = Date.parse(row.createdAt);
    if (Number.isFinite(t) && t >= today) groups[0].rows.push(row);
    else if (Number.isFinite(t) && t >= yesterday) groups[1].rows.push(row);
    else groups[2].rows.push(row);
  }
  return groups.filter((g) => g.rows.length > 0);
}

/**
 * The approximate USD value of an ETH amount, drawn with the approx sign, or
 * null for other assets, zero amounts or no rate.
 */
export function usdLine(amount: string | number, asset: string, usdPerEth: number | null): string | null {
  if (usdPerEth == null || String(asset).toUpperCase() !== 'ETH') return null;
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  const usd = n * usdPerEth;
  return `≈ $${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * The list History and Scan both read. A loaded activity list wins. The
 * transfer fallback is only for a response that predates the activity field,
 * and it stays a flat sent row: the history route is what knows direction.
 */
export function activityRows(activity: ActivityItem[], history: TransferRow[]): ActivityItem[] {
  if (activity.length > 0) return activity;
  return history.map((row) => ({
    id: row.id,
    type: (row.kind === 'swap' ? 'swap' : 'transfer') as ActivityItem['type'],
    direction: 'out' as const,
    amount: row.amount_eth,
    asset: row.asset || 'ETH',
    status: row.status,
    txHash: row.tx_hash,
    createdAt: row.created_at,
    label: `Sent ${row.amount_eth} ${row.asset || 'ETH'}`,
    counterparty: row.to_address,
  }));
}

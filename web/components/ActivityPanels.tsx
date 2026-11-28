'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AppSection } from './AppSection';
import { useDashboard } from './DashboardProvider';
import { ShareReceiptButton } from './ShareReceiptButton';
import { ShareClaimCard } from './ShareClaimCard';
import {
  ArrowDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  NftsIcon,
  SwapArrowsIcon,
} from './ExploreIcons';
import type { ActivityItem, ClaimTrack } from '../lib/dashboardTypes';
import { shortAddr } from '../lib/dashboardTypes';
import { formatAmount } from '../lib/amountDisplay';
import {
  DAY_KEY,
  HISTORY_FILTERS,
  HISTORY_FILTER_KEY,
  activityRows,
  categoryOf,
  claimStatusKey,
  claimStepKey,
  groupByDay,
  matchesFilter,
  rowTitleKey,
  statusPill,
  statusPillKey,
  usdLine,
  type HistoryFilter,
  type Tone,
} from '../lib/historyView';
import { useLocale } from './LocaleProvider';
import { DATE_LOCALE } from '../lib/locale';
import { relativeTime } from '../lib/relativeTime';
import type { MessageKey } from '../lib/i18n/messages';

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/**
 * Waiting-for-you and Activity, as one pair of panels.
 *
 * Extracted from app/dashboard/history/page.tsx when history became a Wallet
 * slide as well as a tab. Two surfaces now render the same thing, and the point
 * of a single component is that they cannot drift: a badge colour or a status
 * line fixed in one place is fixed in both, which a copy would not give.
 *
 * It renders no top bar. Each host supplies its own, because the tab is a page
 * with a title and the slide sits under the Wallet bar.
 *
 * Activity: filters (All, Send, Receive, Swap, Claim, NFT), Today / Yesterday /
 * Earlier, one card per move with who, which channel, the amount and its USD
 * value, and a status pill. Tapping a card opens its details and explorer link.
 * A claim the reader sent shows its own status, what has happened to it, its
 * expiry, and a cancel while it is still waiting.
 *
 * Words are in the reader's UI language. A row's own description (the "What"
 * line, and the second line of a claim or NFT row) is the server's, shared with
 * chat, and stays as written.
 */

/** The icon circle: money in green, swaps gold, a failed send red, the rest neutral. */
function typeClass(row: ActivityItem) {
  const cat = categoryOf(row);
  if (statusPill(row.status).tone === 'bad') return 'bg-[#2a1414] text-[#f05252]';
  if (row.direction === 'in') return 'bg-[#10261a] text-[#2fd27a]';
  if (cat === 'swap') return 'bg-[#2a2310] text-sun';
  if (cat === 'nft') return 'bg-[#221d14] text-[#e6c88a]';
  if (cat === 'claim') return 'bg-[#1f1c12] text-sun';
  return 'bg-[#1b1c20] text-[#ececec]';
}

function TypeIcon({ row }: { row: ActivityItem }) {
  const cat = categoryOf(row);
  if (cat === 'swap') return <SwapArrowsIcon size={20} />;
  if (cat === 'nft') return <NftsIcon size={20} />;
  if (row.type === 'claim') return <ClockIcon size={20} />;
  return <ArrowDownIcon size={20} className={row.direction === 'in' ? '' : 'rotate-180'} />;
}

const PILL: Record<Tone, string> = {
  good: 'bg-[#10261a] text-[#2fd27a]',
  pending: 'bg-[#2a2310] text-sun',
  bad: 'bg-[#2a1414] text-[#f05252]',
  neutral: 'bg-[#1b1c20] text-[#cfcfcf]',
};

/** One rule, shared with chat via lib/amountDisplay.js. */
const fmtAmt = formatAmount;

function amountLine(row: ActivityItem) {
  const sign = row.direction === 'in' ? '+' : '-';
  return `${sign}${fmtAmt(row.amount)} ${row.asset}`;
}

/** The card title, from lib/historyView.ts so both surfaces word it the same. */
function typeBadge(row: ActivityItem, t: T) {
  return t(rowTitleKey(row));
}

/** The pill's words in the reader's language; a status with no key as written. */
function pillLabel(status: string, t: T): string {
  const { key } = statusPillKey(status);
  return key ? t(key) : statusPill(status).label;
}

/** Who it was with, or what it was: "From @john", "To 0x2348...5903", "ETH to FLZ", the NFT action. */
function secondaryLine(row: ActivityItem, t: T) {
  const cat = categoryOf(row);
  if (cat === 'swap') {
    return row.assetSecondary ? `${row.asset} → ${row.assetSecondary}` : row.label;
  }
  if (cat === 'nft') return row.label;
  if (row.type === 'claim') return row.label;
  const who = row.counterparty
    ? row.counterparty.startsWith('0x')
      ? shortAddr(row.counterparty)
      : row.counterparty
    : null;
  if (row.direction === 'in') {
    // A received row's label carries the payer ("Received 0.01 ETH from @john").
    const from = row.label.match(/ from (.+)$/);
    return from ? t('history.fromWho', { who: from[1] }) : t('history.title.received');
  }
  return who ? t('history.toWho', { who }) : row.label;
}

type Props = {
  /**
   * Whether the empty state offers a link to Wallet. False on the Wallet slide,
   * where it would send someone to the page they are already reading.
   */
  showWalletLink?: boolean;
};

export function ActivityPanels({ showWalletLink = true }: Props) {
  const { activity, waiting, history, explorerBase, historyUsdPerEth } = useDashboard();
  const { t } = useLocale();
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [open, setOpen] = useState<string | null>(null);

  const rows = activityRows(activity, history);

  const visible = rows.filter((row) => matchesFilter(row, filter));

  return (
    <>
      {waiting.length > 0 ? (
        <AppSection
          title={t('history.waiting')}
          helper={t('history.waitingHelp')}
          badge={String(waiting.length)}
        >
          <ul className="space-y-2">
            {waiting.map((c) => (
              <li
                key={c.id}
                className="flex items-center justify-between gap-3 border-b border-border pb-2 last:border-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="font-sans text-sm tracking-wide text-paper">{c.label}</p>
                  {c.counterparty ? (
                    <p className="mt-0.5 text-xs text-muted">{c.counterparty}</p>
                  ) : null}
                </div>
                {c.canClaimOnWeb && c.claimToken ? (
                  <Link
                    href={`/claim/${c.claimToken}`}
                    className="shrink-0 text-xs text-lime no-underline hover:text-gold"
                  >
                    {t('history.claimLink')}
                  </Link>
                ) : (
                  <span className="shrink-0 text-xs text-muted">{t('history.claimInChat')}</span>
                )}
              </li>
            ))}
          </ul>
        </AppSection>
      ) : null}

      <section className="grid gap-[12px]" aria-label={t('history.activity')}>
        <div className="-mx-1 flex gap-[6px] overflow-x-auto px-1 pb-[2px] [scrollbar-width:none]" role="tablist" aria-label={t('history.filterAria')}>
          {HISTORY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`hit-y-44 h-[32px] shrink-0 rounded-full border px-[11px] font-sans text-[12.5px] ${
                filter === f.id ? 'border-sun bg-sun font-semibold text-[#1a1405]' : 'border-[#2a2b30] text-[#d6d6d6] hover:text-white'
              }`}
            >
              {t(HISTORY_FILTER_KEY[f.id])}
            </button>
          ))}
        </div>

        {rows.length === 0 ? (
          <div className="rounded-[12px] border border-[#23242a] bg-[#0d0d0e] p-[16px]">
            <p className="m-0 text-xs leading-relaxed text-muted">{t('history.empty')}</p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <Link href="/dashboard/swap" className="btn btn-primary flex-1 text-sm no-underline">
                {t('history.openSwap')}
              </Link>
              {showWalletLink ? (
                <Link href="/dashboard/wallet" className="btn btn-ghost flex-1 text-sm no-underline">
                  {t('nav.wallet')}
                </Link>
              ) : null}
            </div>
          </div>
        ) : visible.length === 0 ? (
          <p className="m-0 font-sans text-[12.5px] text-[#a9a9a9]">
            {t('history.nothingUnder', { filter: t(HISTORY_FILTER_KEY[filter]) })}
          </p>
        ) : (
          groupByDay(visible).map((group) => (
            <div key={group.key} className="grid gap-[10px]">
              <h3 className="m-0 font-sans text-[15px] font-semibold text-[#9a9a9a]">{t(DAY_KEY[group.key])}</h3>
              {group.rows.map((row) => (
                <HistoryCard
                  key={row.id}
                  row={row}
                  usdPerEth={historyUsdPerEth}
                  explorerBase={explorerBase}
                  open={open === row.id}
                  onToggle={() => setOpen((cur) => (cur === row.id ? null : row.id))}
                />
              ))}
            </div>
          ))
        )}
      </section>
    </>
  );
}

/** One move: icon, what it was, who with, amount and status; tap for the details. */
function HistoryCard({
  row,
  usdPerEth,
  explorerBase,
  open,
  onToggle,
}: {
  row: ActivityItem;
  usdPerEth: number | null;
  explorerBase: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { t, locale } = useLocale();
  const pill = row.claim ? claimPill(row.claim, t) : { label: pillLabel(row.status, t), tone: statusPill(row.status).tone };
  const cat = categoryOf(row);
  const hasAmount = Number(row.amount) > 0;
  const usd = usdLine(row.amount, row.asset, usdPerEth);
  // A wallet the reader sent to is theirs to see and copy; nothing about the other side of a received row.
  const address =
    row.direction === 'out' && cat === 'send' && row.counterparty && /^0x[0-9a-fA-F]{40}$/.test(row.counterparty)
      ? row.counterparty
      : null;
  const detailsId = `history-${row.id}`;

  return (
    <article className="rounded-[14px] border border-[#23242a] bg-[#0d0d0e]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={detailsId}
        className="flex w-full items-center gap-[12px] p-[14px] text-left"
      >
        <span className={`flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full ${typeClass(row)}`} aria-hidden>
          <TypeIcon row={row} />
        </span>
        <span className="grid min-w-0 flex-1 gap-[3px]">
          <span className="font-sans text-[15px] font-semibold text-white">{typeBadge(row, t)}</span>
          <span className="flex min-w-0 items-center gap-[6px] font-sans text-[13px] text-[#bdbdbd]">
            <span className="truncate">{secondaryLine(row, t)}</span>
            {row.channel && row.direction === 'in' && cat !== 'swap' ? (
              <span className="shrink-0 text-[#8d8d8d]">· {row.channel}</span>
            ) : null}
            {cat === 'swap' ? <SwapArrowsIcon size={13} className="shrink-0 text-[#8d8d8d]" /> : null}
          </span>
          {row.note ? <span className="truncate font-sans text-[12px] text-[#9a9a9a]">{row.note}</span> : null}
          {row.businessFee ? (
            <span className="truncate font-sans text-[12px] text-[#9a9a9a]">
              {t('history.businessFee', { kept: row.businessFee.kept, gross: row.businessFee.gross, unit: row.asset })}
            </span>
          ) : null}
          <span className="font-sans text-[12px] text-[#8d8d8d]">{relativeTime(row.createdAt, Date.now(), t, DATE_LOCALE[locale], true)}</span>
        </span>
        {/* Capped so a long amount truncates here instead of squeezing the title or widening the card. */}
        <span className="flex min-w-0 max-w-[48%] shrink-0 flex-col items-end gap-[4px]">
          {hasAmount ? (
            <span className={`max-w-full truncate font-sans text-[15px] font-semibold ${row.direction === 'in' ? 'text-[#2fd27a]' : 'text-white'}`}>
              {amountLine(row)}
            </span>
          ) : null}
          {cat === 'swap' && row.amountSecondary && row.assetSecondary ? (
            <span className="max-w-full truncate font-sans text-[12.5px] text-[#a9a9a9]">
              +{fmtAmt(row.amountSecondary)} {row.assetSecondary}
            </span>
          ) : usd ? (
            <span className="max-w-full truncate font-sans text-[12.5px] text-[#a9a9a9]">{usd}</span>
          ) : null}
          <span className={`rounded-[6px] px-[9px] py-[2px] font-sans text-[11.5px] ${PILL[pill.tone]}`}>{pill.label}</span>
        </span>
        <ChevronRightIcon size={15} className={`shrink-0 text-[#8d8d8d] transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>

      {open ? (
        <div id={detailsId} className="grid gap-[8px] border-t border-[#1f1f22] px-[14px] pb-[14px] pt-[12px] font-sans text-[12px]">
          <Detail label={t('history.what')} value={row.label} />
          {row.channel ? <Detail label={t('history.channel')} value={row.channel} /> : null}
          {row.businessFee ? (
            <Detail
              label={t('history.businessFeeLabel')}
              value={t('history.businessFeeValue', { kept: row.businessFee.kept, gross: row.businessFee.gross, unit: row.asset })}
            />
          ) : null}
          {address ? (
            <Detail
              label={t('pay.to')}
              value={
                <span className="inline-flex items-center gap-[6px]">
                  <span className="font-mono">{shortAddr(address)}</span>
                  <CopyAddress value={address} />
                </span>
              }
            />
          ) : null}
          <Detail label={t('history.statusLabel')} value={pill.label} />
          <Detail label={t('history.when')} value={new Date(row.createdAt).toLocaleString(DATE_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short' })} />
          {row.claim ? <ClaimDetails claim={row.claim} /> : null}
          {row.txHash && explorerBase ? (
            <a
              href={`${explorerBase}/tx/${row.txHash}`}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-[6px] justify-self-start text-sun no-underline"
            >
              {t('pay.viewOnExplorer')} <ExternalLinkIcon size={12} />
            </a>
          ) : null}
          {receiptable(row) ? <ShareReceiptButton transferId={row.id} className="justify-self-start text-left text-sun disabled:opacity-60" /> : null}
        </div>
      ) : null}
    </article>
  );
}

/** A sent claim's chip: done is good, ended without a payout is neutral, the rest is still waiting. */
function claimPill(claim: ClaimTrack, t: T): { label: string; tone: Tone } {
  const key = claimStatusKey(claim.statusLabel);
  const label = key ? t(key) : claim.statusLabel;
  if (claim.statusLabel === 'Claimed') return { label, tone: 'good' };
  if (claim.statusLabel === 'Cancelled' || claim.statusLabel === 'Expired') return { label, tone: 'neutral' };
  return { label, tone: 'pending' };
}

/** One timeline line in the reader's language; a line with no key as written. */
function stepLabel(label: string, t: T): string {
  const step = claimStepKey(label);
  return step ? t(step.key, step.vars) : label;
}

/** What happened to a claim the reader sent, its expiry, and the cancel while it waits. */
function ClaimDetails({ claim }: { claim: ClaimTrack }) {
  const { refreshAll } = useDashboard();
  const { t, locale } = useLocale();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function cancel() {
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch('/api/claim/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claimId: claim.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(body.error || t('history.errCancel'));
        return;
      }
      setConfirming(false);
      await refreshAll();
    } catch {
      setMsg(t('history.errCancel'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {claim.expiresAt ? (
        <Detail label={t('claim.expires')} value={new Date(claim.expiresAt).toLocaleString(DATE_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short' })} />
      ) : null}
      <div className="flex items-start justify-between gap-[12px]">
        <span className="shrink-0 text-[#8d8d8d]">{t('history.timeline')}</span>
        <ol className="m-0 grid list-none gap-[4px] p-0 text-right text-[#e6e6e6]">
          {claim.timeline.map((step, i) => (
            <li key={`${step.label}-${i}`}>
              {stepLabel(step.label, t)}
              <span className="ml-[6px] text-[#8d8d8d]">{new Date(step.at).toLocaleString(DATE_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </li>
          ))}
        </ol>
      </div>
      {claim.share ? <ShareClaimCard claimId={claim.id} share={claim.share} /> : null}
      {claim.canCancel ? (
        confirming ? (
          <div className="grid gap-[8px]">
            <p className="m-0 text-[#e6e6e6]">{t('history.cancelConfirm')}</p>
            <div className="flex gap-[8px]">
              <button type="button" className="btn btn-ghost text-sm" disabled={busy} onClick={() => setConfirming(false)}>
                {t('history.keep')}
              </button>
              <button type="button" className="btn btn-primary text-sm" disabled={busy} onClick={() => void cancel()}>
                {busy ? t('history.cancelling') : t('history.cancelClaim')}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="justify-self-start text-left text-sun" onClick={() => setConfirming(true)}>
            {t('history.cancelClaim')}
          </button>
        )
      ) : null}
      {msg ? <p className="m-0 text-[#f05252]">{msg}</p> : null}
    </>
  );
}

const TRANSFER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A confirmed payment either way has a receipt; swaps, claims and faucet rows do not. */
function receiptable(row: ActivityItem): boolean {
  return (row.type === 'transfer' || row.type === 'receive') && row.status === 'confirmed' && TRANSFER_ID_RE.test(row.id);
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-[12px]">
      <span className="shrink-0 text-[#8d8d8d]">{label}</span>
      <span className="min-w-0 break-words text-right text-[#e6e6e6]">{value}</span>
    </div>
  );
}

function CopyAddress({ value }: { value: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      aria-label={copied ? t('common.addressCopied') : t('passkey.copyAddress')}
      className="hit-44 text-[#bdbdbd] hover:text-white"
    >
      {copied ? t('pay.copied') : <CopyIcon size={13} />}
    </button>
  );
}

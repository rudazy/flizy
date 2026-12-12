'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { DATE_LOCALE } from '../lib/locale';
import type { MessageKey } from '../lib/i18n/messages';

/**
 * The merchant's payment requests, on /dashboard/business: make one (an
 * exact tUSD amount, an optional order number and description, and how long
 * the customer has), share its link, see where each one stands, and cancel a
 * pending one. Requests are made and cancelled through /api/business/requests
 * (web/lib/merchantRequests.ts); the list and the sales overview over it (what
 * was received, the fees, requests by status, over 7, 30 or 90 days, filtered
 * all, paid or pending) come from /api/business/sales (web/lib/merchantSales.ts).
 * The business fee is fixed when a request is made and shown on it.
 */

type Status = 'pending' | 'partly_paid' | 'processing' | 'paid' | 'expired' | 'cancelled' | 'failed';
type Request = {
  id: string;
  token: string;
  status: Status;
  amount: string;
  received: string;
  excess: string | null;
  assetLabel: string;
  reference: string | null;
  description: string | null;
  feeBps: number;
  createdAt: string;
  expiresAt: string;
  refundDue: boolean;
};

type Overview = {
  assetLabel: string;
  received: string;
  fees: string;
  counts: { paid: number; pending: number; expired: number; cancelled: number; failed: number };
  truncated: boolean;
  requests: Request[];
  pricing?: Pricing;
};

/** What the next request will cost (web/lib/merchantPricing.ts pricingStatus). */
type Pricing = {
  feesOn: boolean;
  feeBps: number;
  pilotUntil: string | null;
  allowance: { used: string; total: string } | null;
  /** Businesses that joined through this account's invite link, and how many qualified. */
  referred?: { joined: number; qualified: number };
};

const CARD = 'rounded-[14px] border border-[#232323] bg-[#101010]';
const EXPIRIES = [24, 72, 168] as const;
const WINDOWS = [7, 30, 90] as const;
const FILTERS = ['all', 'paid', 'pending'] as const;
const ERROR_KEY: Record<string, MessageKey> = {
  amount: 'req.hub.errAmount',
  reference: 'req.hub.errReference',
  description: 'req.hub.errDescription',
  characters: 'req.hub.errCharacters',
  limited: 'req.hub.errLimit',
};

function linkFor(token: string): string {
  return `${window.location.origin}/pay/o/${token}`;
}

export function MerchantRequests({ businessName }: { businessName: string | null }) {
  const { t, locale } = useLocale();
  const tRef = useRef(t);
  tRef.current = t;
  const [list, setList] = useState<Request[] | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [days, setDays] = useState<(typeof WINDOWS)[number]>(30);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [hours, setHours] = useState<number>(72);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [confirmCancel, setConfirmCancel] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/business/sales?days=${days}&filter=${filter}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(body.requests)) {
        setError(tRef.current('req.hub.errLoad'));
        return;
      }
      setOverview(body as Overview);
      setList(body.requests as Request[]);
    } catch {
      setError(tRef.current('req.hub.errLoad'));
    }
  }, [days, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/business/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, reference, description, expiresInHours: hours }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(t(ERROR_KEY[String(body.code)] || 'req.hub.errSave'));
        return;
      }
      setAmount('');
      setReference('');
      setDescription('');
      // The overview and the list are read again, so the new request is counted.
      await load();
    } catch {
      setError(t('req.hub.errSave'));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/business/requests/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) setError(t('req.hub.errCancel'));
      else await load();
    } catch {
      setError(t('req.hub.errCancel'));
    } finally {
      setBusy(false);
      setConfirmCancel('');
    }
  }

  async function share(r: Request) {
    const link = linkFor(r.token);
    const text = t('req.hub.shareText', {
      name: businessName || t('business.payChip'),
      amount: r.amount,
      asset: r.assetLabel,
      ref: r.reference ? ` (${r.reference})` : '',
      link,
    });
    const nav = navigator as Navigator & { share?: (data: { text: string }) => Promise<void> };
    if (typeof nav.share === 'function') {
      try {
        await nav.share({ text });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    await copy(r.id, text);
  }

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied(''), 2000);
    } catch {
      setCopied('');
    }
  }

  const day = (iso: string) => new Date(iso).toLocaleString(DATE_LOCALE[locale], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  /** One line: the pilot, this month's free volume, the fee, or none. Never promised as permanent. */
  function pricingLine(p: Pricing): string {
    const fee = `${p.feeBps / 100}%`;
    if (!p.feesOn) return t('pricing.none');
    if (p.pilotUntil) return t('pricing.pilot', { date: new Date(p.pilotUntil).toLocaleDateString(DATE_LOCALE[locale], { day: 'numeric', month: 'short', year: 'numeric' }) });
    if (p.allowance) return t('pricing.allowance', { used: p.allowance.used, total: p.allowance.total, fee });
    return p.feeBps > 0 ? t('pricing.fee', { fee }) : t('pricing.none');
  }

  return (
    <section className="grid gap-3">
      <div className="grid gap-1 px-1">
        <h2 className="m-0 font-sans text-[18px] font-semibold text-paper">{t('req.hub.title')}</h2>
        <p className="m-0 text-[13px] leading-relaxed text-[#bdb6ab]">{t('req.hub.intro')}</p>
      </div>

      <div className={`${CARD} grid gap-3 p-4`}>
        <h3 className="m-0 font-sans text-[15px] font-semibold text-paper">{t('req.hub.new')}</h3>
        <label className="grid gap-1.5 text-sm text-paper">
          {t('req.hub.amount')}
          <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10.00" />
        </label>
        <label className="grid gap-1.5 text-sm text-paper">
          {t('req.hub.reference')}
          <input className="input" maxLength={40} value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t('req.hub.referencePh')} />
        </label>
        <label className="grid gap-1.5 text-sm text-paper">
          {t('req.hub.description')}
          <input className="input" maxLength={140} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('req.hub.descriptionPh')} />
        </label>
        <label className="grid gap-1.5 text-sm text-paper">
          {t('req.hub.expiry')}
          <select className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {EXPIRIES.map((h) => (
              <option key={h} value={h}>
                {h < 48 ? t('req.hub.hours', { hours: String(h) }) : t('req.hub.days', { days: String(h / 24) })}
              </option>
            ))}
          </select>
        </label>
        {error ? <div className="alert alert-error text-sm">{error}</div> : null}
        {overview?.pricing ? <p className="m-0 text-xs text-[#bdb6ab]">{pricingLine(overview.pricing)}</p> : null}
        {overview?.pricing?.referred && overview.pricing.referred.joined > 0 ? (
          <p className="m-0 text-xs text-[#bdb6ab]">{t('referral.count', { joined: String(overview.pricing.referred.joined), qualified: String(overview.pricing.referred.qualified) })}</p>
        ) : null}
        <button type="button" className="btn btn-primary w-full" disabled={busy || !amount.trim()} onClick={() => void create()}>
          {busy ? t('req.hub.creating') : t('req.hub.create')}
        </button>
        <p className="m-0 text-xs text-muted">{t('req.hub.testnet')}</p>
      </div>

      {overview ? (
        <div className={`${CARD} grid gap-3 p-4`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="m-0 text-xs text-muted">{t('sales.received', { days: String(days) })}</p>
              <p className="m-0 mt-1 font-sans text-[26px] font-bold text-paper">
                {overview.received} {overview.assetLabel}
              </p>
              <p className="m-0 text-xs text-muted">
                {overview.fees === '0' ? t('sales.noFees') : t('sales.fees', { fees: overview.fees, asset: overview.assetLabel })}
              </p>
            </div>
            <select className="input !w-auto" aria-label={t('sales.window')} value={days} onChange={(e) => setDays(Number(e.target.value) as (typeof WINDOWS)[number])}>
              {WINDOWS.map((d) => (
                <option key={d} value={d}>
                  {t('req.hub.days', { days: String(d) })}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label={t('sales.paid')} value={overview.counts.paid} />
            <Stat label={t('sales.pending')} value={overview.counts.pending} />
            <Stat label={t('sales.closed')} value={overview.counts.expired + overview.counts.cancelled + overview.counts.failed} />
          </div>
          {overview.truncated ? <p className="m-0 text-xs text-[#e0b070]">{t('sales.truncated')}</p> : null}
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('sales.filter')}>
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                className={`btn !px-3 !py-1.5 text-xs ${filter === f ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setFilter(f)}
              >
                {t(`sales.filter.${f}` as MessageKey)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {list && list.length === 0 ? <p className="m-0 px-1 text-sm text-muted">{t('req.hub.none')}</p> : null}
      {(list || []).map((r) => {
        const open = r.status === 'pending' || r.status === 'partly_paid';
        const status =
          r.status === 'partly_paid'
            ? t('req.status.partly_paid', { received: r.received, amount: r.amount, asset: r.assetLabel })
            : t(`req.status.${r.status}` as MessageKey);
        return (
          <div key={r.id} className={`${CARD} grid gap-2 p-4`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="m-0 font-sans text-[18px] font-semibold text-paper">
                  {r.amount} {r.assetLabel}
                </p>
                {r.reference ? <p className="m-0 break-words text-[13px] text-[#bdb6ab]">{r.reference}</p> : null}
                {r.description ? <p className="m-0 break-words text-[13px] text-[#9a958c]">{r.description}</p> : null}
              </div>
              <span className={`shrink-0 text-right text-[12px] ${r.status === 'paid' ? 'text-[#3ddc84]' : open ? 'text-sun' : 'text-[#9a958c]'}`}>{status}</span>
            </div>
            <p className="m-0 text-xs text-muted">
              {day(r.createdAt)}
              {open ? ` · ${t('req.expires', { date: day(r.expiresAt) })}` : ''}
            </p>
            <p className="m-0 text-xs text-muted">{r.feeBps > 0 ? t('req.hub.fee', { fee: `${r.feeBps / 100}%` }) : t('req.hub.feeNone')}</p>
            {r.excess ? <p className="m-0 text-xs text-[#e0b070]">{t('req.hub.excess', { excess: r.excess, asset: r.assetLabel })}</p> : null}
            {r.refundDue ? <p className="m-0 text-xs text-[#e0b070]">{t('req.hub.refundDue', { received: r.received, asset: r.assetLabel })}</p> : null}
            {open ? (
              confirmCancel === r.id ? (
                <div className="grid gap-2">
                  <p className="m-0 text-sm text-paper">{t('req.hub.cancelConfirm')}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirmCancel('')}>
                      {t('req.hub.keep')}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void cancel(r.id)}>
                      {t('req.hub.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary !px-3 !py-1.5 text-xs" onClick={() => void share(r)}>
                    {t('req.hub.share')}
                  </button>
                  <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => void copy(r.id, linkFor(r.token))}>
                    {copied === r.id ? t('req.hub.copied') : t('req.hub.copy')}
                  </button>
                  {r.status === 'pending' ? (
                    <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setConfirmCancel(r.id)}>
                      {t('req.hub.cancel')}
                    </button>
                  ) : null}
                </div>
              )
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-[10px] border border-[#232323] bg-[#0c0c0d] px-2 py-2.5">
      <p className="m-0 font-sans text-[20px] font-semibold text-paper">{value}</p>
      <p className="m-0 text-[11px] text-muted">{label}</p>
    </div>
  );
}

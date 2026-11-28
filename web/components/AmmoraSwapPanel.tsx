'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { announceTx } from '../lib/txSignal';
import { ArrowLeftIcon } from './ExploreIcons';
import { useLocale } from './LocaleProvider';

/**
 * The swap screen on the Ammora venue: buy or sell one Ammora token against
 * native ETH. Shown by /dashboard/swap?venue=ammora only when
 * NEXT_PUBLIC_AMMORA_ENABLED is "true".
 *
 * The plan shows what the server will hold the swap to: the minimum received,
 * Ammora's fee with its rate, price impact (when Ammora reports it; otherwise
 * unavailable, said so rather than guessed), the token's contract and the
 * Ammora source label.
 * On testnet an Ammora swap takes no PIN, like a Flizy swap. The swap goes
 * through /api/swap/execute and Flizy's own executor. Back returns to
 * the Ammora launches view. Words are in the reader's UI language; the fee's
 * label is Ammora's, as the server sends it.
 */

type TokenView = { address: string; symbol: string; name: string; tradable: boolean; label: string };
type Quote = {
  amountOut: string;
  amountOutMin: string;
  fee: { amountEth: string; rate: string; label: string };
  priceImpact: string;
  token: TokenView;
};

const SLIPPAGE_BPS = 100;
const QUOTE_DEBOUNCE_MS = 400;
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

export function AmmoraSwapPanel({ initialToken }: { initialToken: string | null }) {
  const { t } = useLocale();
  // Read inside the quote callback without making a language change fetch a new quote.
  const tRef = useRef(t);
  tRef.current = t;
  const [tokens, setTokens] = useState<TokenView[] | null>(null);
  const [token, setToken] = useState(initialToken || '');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('0.001');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteFor, setQuoteFor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [explorerUrl, setExplorerUrl] = useState('');
  const seq = useRef(0);

  useEffect(() => {
    fetch('/api/ammora/tokens', { cache: 'no-store' })
      .then((res) => res.json().catch(() => ({})))
      .then((body) => {
        const list: TokenView[] = Array.isArray(body.tokens) ? body.tokens.filter((t: TokenView) => t.tradable) : [];
        setTokens(list);
        if (!initialToken && list[0]) setToken(list[0].address);
      })
      .catch(() => setTokens([]));
  }, [initialToken]);

  const inputs = `${side}|${token}|${amount}`;
  const loadQuote = useCallback(async () => {
    if (!token || !(Number(amount) > 0)) {
      setQuote(null);
      return;
    }
    const mine = ++seq.current;
    setError('');
    const q = new URLSearchParams({ venue: 'ammora', side, token, amount, slippageBps: String(SLIPPAGE_BPS) });
    try {
      const res = await fetch(`/api/swap/quote?${q}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (mine !== seq.current) return;
      if (!res.ok) {
        setQuote(null);
        setError(body.error || tRef.current('ammora.errQuote'));
        return;
      }
      setQuote(body);
      setQuoteFor(`${side}|${token}|${amount}`);
    } catch {
      if (mine === seq.current) setError(tRef.current('ammora.errQuote'));
    }
  }, [side, token, amount]);

  useEffect(() => {
    const timer = setTimeout(loadQuote, QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [loadQuote]);

  // A quote counts only for the inputs it was made for.
  const shown = quote && quoteFor === inputs ? quote : null;
  const selected = (tokens || []).find((item) => item.address.toLowerCase() === token.toLowerCase());
  const symbol = shown?.token.symbol || selected?.symbol || t('ammora.tokenWord');

  async function swap() {
    if (!shown || busy) return;
    setBusy(true);
    setError('');
    setExplorerUrl('');
    try {
      const res = await fetch('/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue: 'ammora',
          side,
          token,
          amount,
          slippageBps: SLIPPAGE_BPS,
          // The minimum on screen. The server refuses a fill below it.
          minOut: shown.amountOutMin,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || t('swap.errSwap'));
        return;
      }
      setExplorerUrl(body.explorerUrl || '');
      announceTx();
      loadQuote();
    } catch {
      setError(t('swap.errSwap'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-[12px]" aria-labelledby="ammora-swap">
      <Link
        href="/dashboard/explore?s=tokens&view=ammora"
        className="hit-y-44 inline-flex h-[36px] w-fit items-center gap-[8px] rounded-[8px] border border-[#2a2b30] bg-[#141416] px-[12px] font-sans text-[12px] font-medium text-white no-underline hover:border-[#6e2c72]"
      >
        <ArrowLeftIcon size={14} />
        {t('ammora.back')}
      </Link>
      <div>
        <h2 id="ammora-swap" className="m-0 font-sans text-[15px] font-bold text-white">
          {t('ammora.title')}
        </h2>
        <p className="m-0 mt-[4px] font-sans text-[10.4px] text-[#a9a9a9]">
          {t('ammora.note')} <Link href="/dashboard/swap">{t('ammora.backFlizy')}</Link>
        </p>
      </div>

      <label className="grid gap-[6px] font-sans text-[10px] text-[#e6e6e6]">
        {t('ammora.tokenField')}
        <select
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="h-[36px] rounded-[5px] border border-[#2a2b30] bg-[#0d0d0e] px-[10px] text-[11px] text-white"
        >
          {token && !selected ? <option value={token}>{short(token)}</option> : null}
          {(tokens || []).map((item) => (
            <option key={item.address} value={item.address}>
              {item.label}
            </option>
          ))}
        </select>
      </label>

      <div className="flex gap-[8px]" role="group" aria-label={t('ammora.side')}>
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setSide(s)}
            aria-pressed={side === s}
            className={`h-[34px] flex-1 rounded-[5px] border font-sans text-[11px] ${
              side === s ? 'border-sun text-sun' : 'border-[#2a2b30] text-[#d6d6d6]'
            }`}
          >
            {s === 'buy' ? t('ammora.buyWith', { symbol }) : t('ammora.sellFor', { symbol })}
          </button>
        ))}
      </div>

      <label className="grid gap-[6px] font-sans text-[10px] text-[#e6e6e6]">
        {t('ammora.youPay', { unit: side === 'buy' ? 'ETH' : symbol })}
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
          className="h-[36px] rounded-[5px] border border-[#2a2b30] bg-[#0d0d0e] px-[10px] font-sans text-[12px] text-white outline-none focus:border-sun/60"
        />
      </label>

      {shown ? (
        <dl className="m-0 grid gap-[6px] rounded-[6px] border border-[#1f1f22] bg-[#0c0c0d] px-[14px] py-[12px] font-sans text-[10.4px]">
          <Row label={t('ammora.receiveAbout')} value={`${shown.amountOut} ${side === 'buy' ? symbol : 'ETH'}`} />
          <Row label={t('ammora.minReceived')} value={`${shown.amountOutMin} ${side === 'buy' ? symbol : 'ETH'}`} />
          <Row label={shown.fee.label} value={`${shown.fee.amountEth} ETH${shown.fee.rate ? ` (${shown.fee.rate})` : ''}`} />
          <Row label={t('ammora.impact')} value={shown.priceImpact === 'unavailable' ? t('ammora.impactNone') : shown.priceImpact} />
          <Row label={t('ammora.tokenField')} value={shown.token.label} />
          <Row label={t('ammora.contract')} value={shown.token.address} mono />
          <Row label={t('ammora.flizyFee')} value={t('ammora.noFee')} />
        </dl>
      ) : null}

      {error ? <p className="alert alert-warn m-0 text-sm">{error}</p> : null}
      {explorerUrl ? (
        <p className="alert alert-ok m-0 text-sm">
          {t('swap.confirmed')}{' '}
          <a href={explorerUrl} target="_blank" rel="noreferrer" className="break-all">
            {explorerUrl}
          </a>
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy || !shown}
        onClick={() => void swap()}
        className="h-[40px] rounded-[5px] bg-sun font-sans text-[12px] font-semibold text-black disabled:opacity-50"
      >
        {busy ? t('swap.swapping') : side === 'buy' ? t('ammora.buyOn', { symbol }) : t('ammora.sellOn', { symbol })}
      </button>
    </section>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-[12px]">
      <dt className="text-[#a9a9a9]">{label}</dt>
      <dd className={`m-0 break-all text-right text-white ${mono ? 'font-mono text-[9.6px]' : ''}`}>{value}</dd>
    </div>
  );
}

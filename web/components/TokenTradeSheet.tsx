'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDashboard } from './DashboardProvider';
import { TradeWalletSwitch, useTradeWallet } from './WalletModeBits';
import { listedByAddress } from '../lib/listedTokens';
import { walletBalances, walletSwap, type WalletSwapQuote } from '../lib/walletTrade';
import { FLZ_TOKEN, WETH_TOKEN, walletErrorText } from '../lib/walletChain';
import { formatEthDisplay, maxSpend } from '../lib/tokenFormat';
import { announceTx } from '../lib/txSignal';
import { useLocale } from './LocaleProvider';
import { fetchSavings, spendable, type SavingsRow } from '../lib/spendable';
import {
  ArrowRightIcon,
  CartIcon,
  CheckIcon,
  CloseIcon,
  EthDiamondIcon,
  ExternalLinkIcon,
  ShieldCheckIcon,
  SwapArrowsIcon,
  SwapVerticalIcon,
} from './ExploreIcons';

/**
 * Buy or sell a listed token from its page, in a bottom sheet.
 *
 * What it shows comes from the swap quote (/api/swap/quote) and the pool
 * price the page already holds; nothing is estimated here except the price
 * impact, which is the quote measured against the pool price with the fees
 * taken out. The trade itself is the existing swap, with the quote's minimum as
 * the limit. A trade keeps the value in the wallet, so on testnet it takes no
 * PIN.
 */

type Quote = {
  amountIn: string;
  amountOut: string;
  amountOutMin: string;
  tokenIn: string;
  tokenOut: string;
  slippagePct: string;
  allInBps: number;
  allInPct: string;
  networkFeeEth: string | null;
  disclosure: string;
  /** Ammora's own impact string, when this quote came from that venue. */
  priceImpact?: string;
};

const UP = 'text-[#2fd27a]';
const DOWN = 'text-[#f05252]';
const REQUOTE_MS = 15000;
const MARKS = [0, 25, 50, 75, 100];

function num(v: string | number | null | undefined): number | null {
  const n = Number(v);
  return v == null || !Number.isFinite(n) ? null : n;
}

function usd(eth: number | null, usdPerEth: number | null): string | null {
  if (eth == null || usdPerEth == null) return null;
  const v = eth * usdPerEth;
  return `≈ $${v.toLocaleString('en-US', { maximumFractionDigits: v < 100 ? 2 : 0 })}`;
}

/** GIWA gas is often below a millionth of an ETH; say so instead of rounding to 0. */
function feeText(fee: number | null): string {
  if (fee == null) return '-';
  if (fee > 0 && fee < 0.000001) return '< 0.000001 ETH';
  return `${trim(fee, 6)} ETH`;
}

/** Up to `digits` decimals, without trailing zeros. */
function trim(v: number, digits: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  return v.toFixed(digits).replace(/\.?0+$/, '');
}

export function TokenTradeSheet({
  side,
  onSide,
  onClose,
  onTraded,
  symbol,
  logo,
  priceEth,
  change24,
  changeUp,
  usdPerEth,
  tokenAddress = null,
  venue = null,
}: {
  side: 'buy' | 'sell';
  onSide: (side: 'buy' | 'sell') => void;
  onClose: () => void;
  onTraded: () => void;
  symbol: string;
  logo: string | null;
  priceEth: number | null;
  change24: string | null;
  changeUp: boolean;
  usdPerEth: number | null;
  /**
   * An imported token's contract. Quotes and the trade name the token by it,
   * because a symbol is whatever its creator typed; null for FLZ, which the
   * swap routes know by name.
   */
  tokenAddress?: string | null;
  /** Ammora launches quote and settle on that venue. Null uses the Flizy pool. */
  venue?: 'ammora' | null;
}) {
  const titleId = useId();
  const { t, locale } = useLocale();
  // Read inside the quote effect without making a language change restart a quote.
  const tRef = useRef(t);
  tRef.current = t;
  const tradeId = tokenAddress || symbol;
  const pool = venue === 'ammora' ? 'Ammora' : 'GIWA';
  const { holdings } = useDashboard();
  // From an outside wallet (wallet mode, or the account's connected wallet): balances and the trade come from it.
  const tradeWallet = useTradeWallet();
  const [walletHeld, setWalletHeld] = useState<{ eth: string; token: string | null } | null>(null);
  const [walletReads, setWalletReads] = useState(0);
  const walletToken = tokenAddress || (symbol.toUpperCase() === 'FLZ' ? FLZ_TOKEN : null);
  const walletDecimals = (walletToken && listedByAddress(walletToken)?.decimals) || 18;
  useEffect(() => {
    if (!tradeWallet) return;
    let live = true;
    walletBalances(tradeWallet.address, walletToken ? [{ address: walletToken, decimals: walletDecimals }] : [])
      .then((b) => live && setWalletHeld({ eth: b.eth, token: walletToken ? b.tokens[walletToken.toLowerCase()] ?? null : null }))
      .catch(() => live && setWalletHeld(null));
    return () => {
      live = false;
    };
  }, [tradeWallet?.address, walletToken, walletDecimals, walletReads]);
  // The Flizy wallet's Savings, taken off Balance and Max. Null until read, or
  // when it cannot be: then no balance is offered rather than one counting Savings.
  const [savings, setSavings] = useState<SavingsRow[] | null>(null);
  useEffect(() => {
    if (tradeWallet) return;
    let live = true;
    void fetchSavings().then((rows) => live && setSavings(rows));
    return () => {
      live = false;
    };
  }, [tradeWallet, holdings]);
  const [amount, setAmount] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState('');
  const [stage, setStage] = useState<'edit' | 'confirm' | 'done'>('edit');
  const [busy, setBusy] = useState(false);
  const [explorerUrl, setExplorerUrl] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const buying = side === 'buy';
  const payAsset = buying ? 'ETH' : symbol;
  const getAsset = buying ? symbol : 'ETH';
  const flizyEth = holdings?.holdings?.native?.balance;
  const ethBalance = tradeWallet
    ? walletHeld?.eth ?? null
    : flizyEth != null && savings
      ? spendable(String(flizyEth), 'ETH', savings)
      : null;
  const tokenRow = (holdings?.holdings?.tokens || []).find((t) =>
    tokenAddress
      ? String(t.address || '').toLowerCase() === tokenAddress.toLowerCase()
      : String(t.symbol || '').toUpperCase() === symbol.toUpperCase()
  );
  const flizyToken =
    tokenRow?.balance != null && savings ? spendable(String(tokenRow.balance), String(tokenRow.symbol || symbol), savings) : null;
  const balance = buying ? ethBalance : tradeWallet ? walletHeld?.token ?? null : flizyToken;
  const spendMax = maxSpend(balance, buying);
  const maxNum = num(spendMax) ?? 0;
  const amountNum = num(amount) ?? 0;
  const pct = maxNum > 0 ? Math.max(0, Math.min(100, Math.round((amountNum / maxNum) * 100))) : 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [busy, onClose]);

  // A new side starts a new trade.
  useEffect(() => {
    setAmount('');
    setQuote(null);
    setError('');
    setStage('edit');
  }, [side]);

  // Quote a moment after typing stops, and again every 15 s while it is open,
  // so the numbers on screen are the ones the trade will use.
  useEffect(() => {
    if (stage !== 'edit') return;
    setQuote(null);
    if (!amount || !(Number(amount) > 0)) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQuoting(true);
      setError('');
      try {
        const params = new URLSearchParams({ side, amount });
        if (venue === 'ammora') {
          if (!tokenAddress) return;
          params.set('venue', 'ammora');
          params.set('token', tokenAddress);
          params.set('slippageBps', '100');
        } else if (buying) params.set('tokenOut', tradeId);
        else params.set('tokenIn', tradeId);
        const res = await fetch(`/api/swap/quote?${params.toString()}`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error || tRef.current('sheet.errQuote'));
          return;
        }
        if (venue === 'ammora') {
          const fee = body.fee && typeof body.fee === 'object' ? body.fee : {};
          const feeLabel = typeof fee.label === 'string' ? fee.label : tRef.current('sheet.ammoraFee');
          const feeRate = typeof fee.rate === 'string' && fee.rate ? ` (${fee.rate})` : '';
          const feeEth = typeof fee.amountEth === 'string' ? fee.amountEth : '';
          setQuote({
            amountIn: amount,
            amountOut: String(body.amountOut ?? ''),
            amountOutMin: String(body.amountOutMin ?? ''),
            tokenIn: buying ? 'ETH' : tradeId,
            tokenOut: buying ? tradeId : 'ETH',
            slippagePct: '1%',
            allInBps: 0,
            allInPct: feeEth ? `${feeLabel}${feeRate}: ${feeEth} ETH` : `${feeLabel}${feeRate}`,
            networkFeeEth: null,
            disclosure: '',
            priceImpact: typeof body.priceImpact === 'string' ? body.priceImpact : 'unavailable',
          });
          return;
        }
        setQuote(body as Quote);
      } catch {
        if (!cancelled) setError(tRef.current('sheet.errQuote'));
      } finally {
        if (!cancelled) setQuoting(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      // A cancelled request never reaches its finally, so clear the flag here.
      setQuoting(false);
    };
  }, [side, amount, tradeId, buying, stage, tick, venue, tokenAddress]);

  // Flizy quotes come back in a few seconds, so refresh them while the sheet is open.
  // An Ammora quote often takes longer than that interval. Restarting it would
  // cancel the request before Review buy can enable, and the server still
  // refuses a fill below the minimum on screen.
  useEffect(() => {
    if (stage !== 'edit' || !amount || venue === 'ammora') return;
    const timer = window.setInterval(() => setTick((n) => n + 1), REQUOTE_MS);
    return () => window.clearInterval(timer);
  }, [stage, amount, venue]);

  const setByPercent = useCallback(
    (p: number) => {
      if (maxNum <= 0) return;
      setAmount(p >= 100 ? String(spendMax) : trim((maxNum * p) / 100, buying ? 6 : 4));
    },
    [maxNum, spendMax, buying]
  );

  const quoteReady = quote != null && Math.abs(Number(quote.amountIn) - amountNum) <= amountNum * 1e-9;
  const outNum = quoteReady ? num(quote.amountOut) : null;
  const minNum = quoteReady ? num(quote.amountOutMin) : null;
  const feeNum = quoteReady ? num(quote.networkFeeEth) : null;

  // The pool price says what this amount would buy with no move at all; the
  // gap to the quote, once the fees are taken out, is the price impact.
  // Ammora reports its own impact. Do not invent one from the probe price.
  let impact: number | null = null;
  if (venue !== 'ammora' && quoteReady && priceEth && outNum != null && amountNum > 0) {
    const afterFees = amountNum * (1 - quote.allInBps / 10000);
    const atSpot = buying ? afterFees / priceEth : afterFees * priceEth;
    impact = atSpot > 0 ? Math.max(0, (1 - outNum / atSpot) * 100) : null;
  }
  const impactTone = impact == null ? '' : impact < 1 ? UP : impact < 3 ? 'text-[#e0a85a]' : DOWN;
  const impactWord = impact == null ? '' : impact < 1 ? t('sheet.low') : impact < 3 ? t('sheet.medium') : t('sheet.high');

  const payEth = buying ? amountNum : priceEth ? amountNum * priceEth : null;
  const getEth = outNum == null ? null : buying ? (priceEth ? outNum * priceEth : null) : outNum;

  async function confirm() {
    if (!quoteReady || busy) return;
    setBusy(true);
    setError('');
    if (tradeWallet) {
      try {
        if (venue === 'ammora') throw new Error(t('sheet.ammoraNeedsAccount'));
        const route = quote as unknown as Partial<WalletSwapQuote>;
        if (!route.feeRouter || !Array.isArray(route.path) || !route.amountInUnits || !route.amountOutMinUnits) {
          throw new Error(t('sheet.quoteAgain'));
        }
        const provider = await tradeWallet.provider();
        if (!provider) throw new Error(t('ext.errReconnect'));
        const result = await walletSwap(provider, tradeWallet.address, route as WalletSwapQuote, WETH_TOKEN);
        setWalletReads((n) => n + 1);
        setExplorerUrl(result.explorerUrl);
        setStage('done');
        onTraded();
      } catch (err) {
        setError(walletErrorText(err, t('sheet.failed')));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const res = await fetch('/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          venue === 'ammora'
            ? {
                venue: 'ammora',
                side,
                token: tokenAddress,
                amount,
                slippageBps: 100,
                minOut: quote?.amountOutMin,
              }
            : {
                side,
                amount,
                tokenIn: buying ? 'ETH' : tradeId,
                tokenOut: buying ? tradeId : 'ETH',
                minOut: quote?.amountOutMin,
              }
        ),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || t('sheet.failed'));
        return;
      }
      setExplorerUrl(typeof body.explorerUrl === 'string' ? body.explorerUrl : null);
      setStage('done');
      announceTx();
      onTraded();
    } catch {
      setError(t('sheet.failed'));
    } finally {
      setBusy(false);
    }
  }

  const logoBox = (size: string, text: string) => (
    <span className="relative shrink-0">
      {logo ? (
        <img src={logo} alt="" className={`${size} rounded-[14px] border border-sun/40 object-cover`} />
      ) : (
        <span className={`${size} flex items-center justify-center rounded-[14px] border border-sun/40 bg-[#0b0b0b] font-sans font-bold text-sun ${text}`} aria-hidden>
          {symbol.slice(0, 1)}.
        </span>
      )}
      {venue === 'ammora' ? (
        <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-[#0c0c0c] bg-[#6e2c72] font-sans text-[9px] font-bold text-white" aria-hidden>
          A
        </span>
      ) : null}
    </span>
  );

  const ethMark = (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#2e2e2e] bg-[#161616] text-[#e6e6e6]">
      <EthDiamondIcon size={22} />
    </span>
  );

  const [titleBefore, titleAfter] = t(buying ? 'token.buy' : 'token.sell').split('{symbol}');

  return createPortal(
    <div lang={locale} className="fixed inset-0 z-[75] flex items-end justify-center bg-black/75 backdrop-blur-[3px] sm:items-center sm:p-4" role="presentation" onClick={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[94dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-t-[24px] border border-b-0 border-[#2c2416] bg-[#0c0c0c] shadow-[0_-24px_70px_rgba(0,0,0,0.65)] sm:rounded-[24px] sm:border-b"
        style={{ background: 'radial-gradient(90% 40% at 80% 0%, rgba(70,50,16,0.55) 0%, rgba(12,12,12,0) 70%), #0c0c0c' }}
      >
        <div className="overflow-y-auto px-4 pb-4 pt-3 sm:px-5">
          <div className="mx-auto h-1 w-10 rounded-full bg-[#3a3a3a]" aria-hidden />
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-[#2e2e2e] bg-[#141414] text-[#e6e6e6]"
            aria-label={t('common.close')}
          >
            <CloseIcon size={16} />
          </button>

          {/* Header */}
          <div className="mt-3 flex items-center gap-3.5 pr-12">
            {logoBox('h-12 w-12', 'text-xl')}
            <div className="min-w-0">
              <h2 id={titleId} className="m-0 font-sans text-[22px] font-bold leading-tight text-[#f5f5f5]">
                {titleBefore}
                <span className="text-sun">{symbol}</span>
                {titleAfter}
              </h2>
              <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[13px] text-[#a9a9a9]">
                <span className="rounded-[6px] bg-[#1c1c1c] px-1.5 py-0.5 text-[11px] font-semibold text-[#e6e6e6]">GIWA</span>
                {priceEth ? <span>{formatEthDisplay(priceEth, 6)} ETH</span> : null}
                {change24 ? <span className={changeUp ? UP : DOWN}>{change24}</span> : null}
              </p>
            </div>
          </div>

          {stage === 'done' ? (
            <div className="mt-6 grid justify-items-center gap-3 pb-2 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full border border-[#2fd27a]/50 bg-[#2fd27a]/10 text-[#2fd27a]">
                <CheckIcon size={26} />
              </span>
              <p className="m-0 font-sans text-xl font-semibold text-[#f5f5f5]">{t('sheet.sent')}</p>
              <p className="m-0 text-sm text-[#a9a9a9]">
                {t(buying ? 'sheet.boughtWith' : 'sheet.soldWith', { amount: trim(amountNum, 6), unit: payAsset })}
              </p>
              {explorerUrl ? (
                <a href={explorerUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 text-sm text-sun no-underline">
                  {t('fund.viewTx')} <ExternalLinkIcon size={13} />
                </a>
              ) : null}
              <button type="button" onClick={onClose} className="hit-y-44 mt-2 h-12 w-full rounded-[12px] border border-[#383838] font-sans text-base text-[#f5f5f5]">
                {t('common.done')}
              </button>
            </div>
          ) : (
            <>
              <p className="m-0 mt-3 text-[13px] text-[#a9a9a9]">
                {t(buying ? 'sheet.introBuy' : 'sheet.introSell', { symbol, pool })}
              </p>

              {/* Buy / Sell */}
              <div className="mt-4 grid grid-cols-2 gap-1 rounded-[14px] border border-[#262626] bg-[#111] p-1" role="tablist" aria-label={t('ammora.side')}>
                {(['buy', 'sell'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="tab"
                    aria-selected={side === s}
                    onClick={() => onSide(s)}
                    disabled={stage === 'confirm'}
                    className={`hit-y-44 flex h-11 items-center justify-center gap-2 rounded-[11px] font-sans text-[15px] font-semibold transition-colors ${
                      side === s ? 'bg-sun text-sun-ink shadow-[0_6px_20px_rgba(247,208,71,0.25)]' : 'text-[#cfcfcf]'
                    }`}
                  >
                    {s === 'buy' ? <CartIcon size={18} /> : <SwapArrowsIcon size={18} className={side === s ? '' : DOWN} />}
                    {t(s === 'buy' ? 'token.buy' : 'token.sell', { symbol })}
                  </button>
                ))}
              </div>

              {stage === 'edit' ? (
                <>
                  <TradeWalletSwitch className="mt-3" />
                  {/* You pay */}
                  <section className="relative mt-3 rounded-[16px] border border-sun/25 bg-[#101010] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="m-0 font-sans text-sm font-semibold text-[#f5f5f5]">{t('pay.youPay')}</p>
                      <p className="m-0 flex items-center gap-2 font-mono text-xs text-[#a9a9a9]">
                        <span className="truncate">
                          {t('pay.balance', { amount: balance == null ? '-' : `${trim(Number(balance), buying ? 6 : 4)} ${payAsset}` })}
                        </span>
                        <button
                          type="button"
                          onClick={() => setByPercent(100)}
                          disabled={maxNum <= 0}
                          className="hit-y-44 h-7 rounded-full border border-sun/50 px-2.5 font-sans text-xs font-semibold text-sun disabled:opacity-40"
                        >
                          {t('pay.max')}
                        </button>
                      </p>
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      {buying ? ethMark : logoBox('h-10 w-10', 'text-base')}
                      <div className="min-w-0">
                        <p className="m-0 font-sans text-base font-semibold text-[#f5f5f5]">{payAsset}</p>
                        <p className="m-0 font-mono text-xs text-[#8f8f8f]">GIWA</p>
                      </div>
                      <div className="ml-auto min-w-0 text-right">
                        <label className="sr-only" htmlFor="trade-amount">
                          {t('ext.amountIn', { unit: payAsset })}
                        </label>
                        <input
                          id="trade-amount"
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="0"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value.replace(',', '.').replace(/[^\d.]/g, ''))}
                          className="w-full min-w-0 bg-transparent text-right font-mono text-[24px] font-semibold text-[#f5f5f5] outline-none placeholder:text-[#555]"
                        />
                        <p className="m-0 font-mono text-xs text-[#8f8f8f]">{usd(payEth, usdPerEth) ?? ' '}</p>
                      </div>
                    </div>

                    {/* Share of balance */}
                    <div className="mt-5">
                      <div className="relative">
                        <span
                          className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-[6px] bg-sun px-1.5 py-0.5 font-mono text-[11px] font-bold text-sun-ink"
                          style={{ left: `${pct}%` }}
                          aria-hidden
                        >
                          {pct}%
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={pct}
                          disabled={maxNum <= 0}
                          onChange={(e) => setByPercent(Number(e.target.value))}
                          aria-label={t('lp.shareSlider')}
                          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-[#262626] accent-sun disabled:opacity-40"
                          style={{ background: `linear-gradient(90deg, #f7d047 ${pct}%, #262626 ${pct}%)` }}
                        />
                      </div>
                      <div className="mt-1.5 flex justify-between">
                        {MARKS.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setByPercent(m)}
                            disabled={maxNum <= 0}
                            className={`hit-y-44 font-mono text-xs ${pct >= m ? 'text-[#e6e6e6]' : 'text-[#7a7a7a]'}`}
                          >
                            {m}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </section>

                  {/* Flip */}
                  <div className="relative z-10 -my-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => onSide(buying ? 'sell' : 'buy')}
                      className="hit-y-44 flex h-11 w-11 items-center justify-center rounded-full border border-sun/50 bg-[#141008] text-sun"
                      aria-label={t(buying ? 'sheet.switchSell' : 'sheet.switchBuy', { symbol })}
                    >
                      <SwapVerticalIcon size={18} />
                    </button>
                  </div>

                  {/* You receive */}
                  <section
                    className="rounded-[16px] border border-[#2fd27a]/30 p-3.5"
                    style={{ background: 'linear-gradient(160deg, rgba(47,210,122,0.10) 0%, rgba(16,16,16,1) 60%)' }}
                  >
                    <p className="m-0 font-sans text-sm font-semibold text-[#f5f5f5]">{t('sheet.receiveEst')}</p>
                    <div className="mt-3 flex items-center gap-3">
                      {buying ? logoBox('h-10 w-10', 'text-base') : ethMark}
                      <p className="m-0 font-sans text-base font-semibold text-[#f5f5f5]">{getAsset}</p>
                      <div className="ml-auto min-w-0 text-right">
                        <p className="m-0 truncate font-mono text-[24px] font-semibold text-[#f5f5f5]">
                          {quoting && !quoteReady ? '...' : outNum != null ? trim(outNum, buying ? 2 : 6) : '0'}
                        </p>
                        <p className="m-0 font-mono text-xs text-[#a9a9a9]">{usd(getEth, usdPerEth) ?? ' '}</p>
                      </div>
                    </div>
                  </section>

                  {/* Figures */}
                  <section className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-[#232323] bg-[#232323]">
                    <Figure label={t('sheet.price', { symbol })} value={priceEth ? `${formatEthDisplay(priceEth, 6)} ETH` : '-'} sub={usd(priceEth, usdPerEth)} />
                    <Figure
                      label={t('ammora.impact')}
                      value={
                        venue === 'ammora' ? (
                          quote?.priceImpact && quote.priceImpact !== 'unavailable' ? quote.priceImpact : t('sheet.unavailable')
                        ) : (
                          <span className={impactTone}>{impact == null ? '-' : `${impact.toFixed(2)}%`}</span>
                        )
                      }
                      sub={venue === 'ammora' || impact == null ? null : <span className={impactTone}>{impactWord}</span>}
                    />
                    <Figure label={t('sheet.networkFee')} value={feeText(feeNum)} sub={usd(feeNum, usdPerEth)} />
                    {buying ? (
                      <Figure
                        label={t('sheet.totalCost')}
                        value={quoteReady ? `${trim(amountNum + (feeNum ?? 0), 6)} ETH` : '-'}
                        sub={quoteReady ? usd(amountNum + (feeNum ?? 0), usdPerEth) : null}
                      />
                    ) : (
                      <Figure label={t('sheet.atLeast')} value={minNum == null ? '-' : `${trim(minNum, 6)} ETH`} sub={usd(minNum, usdPerEth)} />
                    )}
                  </section>

                  {/* Rate */}
                  <div className="mt-3 flex items-center gap-3 rounded-[14px] border border-[#232323] bg-[#101010] px-3.5 py-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[#2e2e2e] text-[#cfcfcf]">
                      <SwapArrowsIcon size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="m-0 font-mono text-sm text-[#f0f0f0]">
                        {priceEth ? (buying ? `1 ETH ≈ ${trim(1 / priceEth, 1)} ${symbol}` : `1 ${symbol} ≈ ${formatEthDisplay(priceEth, 6)} ETH`) : '-'}
                      </p>
                      <p className="m-0 text-xs text-[#8f8f8f]">
                        {t('sheet.pricedFrom', { pool })}
                        {quoteReady ? ` · ${t('sheet.slippageLimit', { pct: quote.slippagePct })}` : ''}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#2fd27a]/35 bg-[#2fd27a]/10 px-2.5 py-1 font-sans text-xs font-semibold text-[#2fd27a]">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#2fd27a]" aria-hidden />
                      {t('sheet.live')}
                    </span>
                  </div>

                  {error ? (
                    <p className="m-0 mt-3 text-sm text-[#e0b070]" role="alert">
                      {error}
                    </p>
                  ) : null}
                </>
              ) : (
                /* Confirm */
                <section className="mt-3 grid gap-3 rounded-[16px] border border-[#232323] bg-[#101010] p-4">
                  <Line label={t('pay.youPay')} value={`${trim(amountNum, 6)} ${payAsset}`} />
                  <Line label={t('sheet.receiveEst')} value={`${outNum == null ? '-' : trim(outNum, buying ? 2 : 6)} ${getAsset}`} />
                  <Line label={t('sheet.atLeast')} value={`${minNum == null ? '-' : trim(minNum, buying ? 2 : 6)} ${getAsset}`} />
                  <Line
                    label={t('sheet.fees')}
                    value={quoteReady ? (venue === 'ammora' ? quote.allInPct : t('sheet.plusNetwork', { fees: quote.allInPct })) : '-'}
                  />
                  <p className="m-0 text-xs leading-relaxed text-[#8f8f8f]">
                    {t('sheet.sendsNote')}
                  </p>
                  {error ? (
                    <p className="m-0 text-sm text-[#e0b070]" role="alert">
                      {error}
                    </p>
                  ) : null}
                </section>
              )}
            </>
          )}
        </div>

        {stage !== 'done' ? (
          <div className="border-t border-[#1c1c1c] bg-[#0c0c0c]/95 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 sm:px-5">
            {stage === 'edit' ? (
              <button
                type="button"
                disabled={!quoteReady || quoting}
                onClick={() => setStage('confirm')}
                className="hit-y-44 flex h-12 w-full items-center justify-center gap-2 rounded-[12px] bg-sun font-sans text-base font-bold text-sun-ink shadow-[0_10px_30px_rgba(247,208,71,0.25)] transition-opacity disabled:opacity-40"
              >
                {buying ? t('sheet.reviewBuy') : t('sheet.reviewSell')} <ArrowRightIcon size={18} />
              </button>
            ) : (
              <div className="grid grid-cols-[auto_1fr] gap-2">
                <button
                  type="button"
                  onClick={() => setStage('edit')}
                  disabled={busy}
                  className="hit-y-44 h-12 rounded-[12px] border border-[#383838] px-5 font-sans text-base text-[#f5f5f5]"
                >
                  {t('pay.back')}
                </button>
                <button
                  type="button"
                  onClick={() => void confirm()}
                  disabled={busy}
                  className="hit-y-44 h-12 rounded-[12px] bg-sun font-sans text-base font-bold text-sun-ink transition-opacity disabled:opacity-40"
                >
                  {busy ? t('claim.sending') : buying ? t('sheet.confirmBuy') : t('sheet.confirmSell')}
                </button>
              </div>
            )}
            <p className="m-0 mt-3 flex items-center gap-2 text-xs text-[#8f8f8f]">
              <ShieldCheckIcon size={15} className="shrink-0 text-[#2fd27a]" />
              {t('sheet.footer')}
            </p>
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  );
}

function Figure({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-[#101010] px-3 py-2.5">
      <p className="m-0 truncate font-sans text-[11px] text-[#8f8f8f]">{label}</p>
      <p className="m-0 mt-0.5 truncate font-mono text-[13px] font-semibold text-[#f0f0f0]">{value}</p>
      {sub ? <p className="m-0 truncate font-mono text-[11px] text-[#8f8f8f]">{sub}</p> : null}
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[#1c1c1c] pb-2.5 last:border-0">
      <span className="text-sm text-[#a9a9a9]">{label}</span>
      <span className="font-mono text-sm text-[#f0f0f0]">{value}</span>
    </div>
  );
}

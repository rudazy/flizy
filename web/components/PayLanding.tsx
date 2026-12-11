'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { PinField, pinReady } from './PinField';
import { txPin } from '../lib/txPin';
import { withinQuickSend } from '../lib/quickSend';
import { PAY_ASSETS, type PayAsset } from '../lib/payAsset';
import { listedBySymbol, symbolLabel } from '../lib/listedTokens';
import { FLZ_TOKEN } from '../lib/walletChain';
import { fetchSavings, spendable } from '../lib/spendable';
import type { PayPreset } from '../lib/payLink';
import { ProfileLink } from './ProfileLink';
import { ShareReceiptButton } from './ShareReceiptButton';
import { ExternalPay } from './ExternalPay';
import { LanguageSelect, useLocale } from './LocaleProvider';
import type { MessageKey } from '../lib/i18n/messages';
import type { PublicBusiness } from '../lib/businessProfileFields';
import {
  ArrowRightIcon,
  CloseIcon,
  CopyIcon,
  EthDiamondIcon,
  ExternalLinkIcon,
  EyeIcon,
  GiwaMarkIcon,
  GlobeIcon,
  InfoIcon,
  RefreshIcon,
} from './ExploreIcons';

/** A sensible example amount per asset, shown as the input placeholder. */
const PLACEHOLDER: Record<PayAsset, string> = { ETH: '0.01', FLZ: '10', TUSD: '20' };

/** ETH kept back on Max, so the payment itself can still pay its gas. */
const ETH_GAS_RESERVE = 0.0005;

const NETWORK = 'GIWA (Ethereum)';

const CARD_BG = { background: 'radial-gradient(80% 45% at 75% 0%, rgba(70, 52, 14, 0.4) 0%, rgba(16, 15, 13, 0) 70%), #0f0f10' };

/** tUSD reads as dollars and cents; ETH and tokens keep up to six places. */
function shown(amount: string, asset: PayAsset): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return amount;
  return asset === 'TUSD'
    ? n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function usd(value: number): string {
  return value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

function shortHash(hash: string): string {
  return hash.length > 20 ? `${hash.slice(0, 6)}...${hash.slice(-8)}` : hash;
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

export function PayLanding({
  refSlug,
  username,
  displayName,
  preset = null,
  outsidePay = false,
  business = null,
}: {
  refSlug: string;
  username: string | null;
  displayName: string | null;
  /** The payee's business profile, when it is a business with a name (web/lib/businessProfile.ts publicBusiness). */
  business?: PublicBusiness | null;
  /** From the link: a suggested amount, asset and note. The payer still reviews and confirms. */
  preset?: PayPreset | null;
  /** The owner lets wallets outside Flizy pay this link (accounts.accept_outside_pay). */
  outsidePay?: boolean;
}) {
  const { t, locale, setLocale } = useLocale();
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [self, setSelf] = useState(false);
  const [payerHandle, setPayerHandle] = useState('');
  const [amount, setAmount] = useState(preset?.amount ?? '');
  const [asset, setAsset] = useState<PayAsset>(preset?.asset ?? 'ETH');
  /** Already flattened and capped by parsePayPreset; the server cleans it again. */
  const note = preset?.note ?? null;
  const unit = symbolLabel(asset);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState(false);
  const [explorer, setExplorer] = useState('');
  const [txHash, setTxHash] = useState('');
  const [transferId, setTransferId] = useState('');
  const [firstPay, setFirstPay] = useState(false);
  const [alreadySaved, setAlreadySaved] = useState(true);
  /** From the preview: paid before, and the most a payment may be without the PIN. */
  const [known, setKnown] = useState(false);
  const [quickSendEth, setQuickSendEth] = useState('0');
  /** The server asked for the PIN on a payment the page thought was quick. */
  const [pinAsked, setPinAsked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSkipped, setSaveSkipped] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [savePassword, setSavePassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  /** Enter the amount, then review it, then pay. Nothing moves before Confirm. */
  const [stage, setStage] = useState<'edit' | 'review'>('edit');
  /**
   * The Flizy fee for this payment (GET /api/pay/fee), shown at review and
   * sent back with it; null when none applies. On top (a total) when the
   * balance covers both, otherwise out of the amount (what they get).
   */
  const [fee, setFee] = useState<PayFeeView | null>(null);
  /** The fee as charged, from the payment's answer, for the paid screen. */
  const [paidFee, setPaidFee] = useState<PayFeeView | null>(null);
  const [quoting, setQuoting] = useState(false);
  /** The payer's Flizy wallet, for Balance and Max. Null until read, and when it cannot be. */
  const [balances, setBalances] = useState<Record<PayAsset, string> | null>(null);
  const [usdPerEth, setUsdPerEth] = useState<number | null>(null);
  const [flzEth, setFlzEth] = useState<number | null>(null);

  const handle = username ? `@${username}` : t('pay.thisAccount');
  // Sign-in returns to the same ask, not to an empty form.
  const presetQuery = new URLSearchParams({
    ...(preset?.amount ? { amount: preset.amount } : {}),
    ...(preset && preset.asset !== 'ETH' ? { asset: preset.asset.toLowerCase() } : {}),
    ...(note ? { for: note } : {}),
  }).toString();
  const next = `/pay/${encodeURIComponent(refSlug)}${presetQuery ? `?${presetQuery}` : ''}`;
  const amountOk = Number(amount) > 0;
  /** Pay a token amount with ETH (POST /api/pay/swap). Off until the payer asks for it. */
  const [withEth, setWithEth] = useState(false);
  const [ethQuote, setEthQuote] = useState<{ maxEth: string } | null>(null);
  // With the transaction PIN off (web/lib/txPin.ts) no payment asks for it.
  // With it on, paying with ETH always does, and so does anything past quick send.
  const needsPin =
    txPin.required && (withEth || pinAsked || !(asset === 'ETH' && known && withinQuickSend(amount, quickSendEth)));

  /** Dollars for one unit of the chosen asset, or null when it cannot be priced. tUSD is one dollar. */
  const usdPerUnit = asset === 'TUSD' ? 1 : asset === 'ETH' ? usdPerEth : flzEth != null && usdPerEth != null ? flzEth * usdPerEth : null;
  // Once paid, what they got: the fee may have come out of the amount.
  const dollars = amountOk && usdPerUnit != null ? Number(paidFee ? paidFee.sendHuman : amount) * usdPerUnit : null;
  const balance = balances ? balances[asset] : null;
  const maxAmount = balance == null ? null : asset === 'ETH' ? Math.max(0, Number(balance) - ETH_GAS_RESERVE) : Number(balance);

  async function quoteWithEth() {
    setMsg('');
    setEthQuote(null);
    try {
      const res = await fetch(`/api/pay/swap?asset=${asset}&amount=${encodeURIComponent(amount)}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.maxEth !== 'string') {
        setMsg(typeof body.error === 'string' ? body.error : t('pay.errPriceEth'));
        setWithEth(false);
        return;
      }
      setEthQuote({ maxEth: body.maxEth });
      setWithEth(true);
    } catch {
      setMsg(t('pay.errPriceEth'));
      setWithEth(false);
    }
  }

  useEffect(() => {
    let live = true;
    // The preview alone says signed in or not, own page or not, and first
    // payment or not, so the form and its warning wait on nothing else.
    fetch(`/api/pay/preview?ref=${encodeURIComponent(refSlug)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!live) return;
        if (res.status === 401) {
          setLoggedIn(false);
          return;
        }
        const info = await res.json().catch(() => ({}));
        if (!live) return;
        setLoggedIn(true);
        if (res.ok) {
          if (info.self) {
            setSelf(true);
            return;
          }
          setFirstPay(Boolean(info.firstPay));
          setAlreadySaved(Boolean(info.alreadySaved));
          setKnown(info.known === true);
          setQuickSendEth(typeof info.quickSendEth === 'string' ? info.quickSendEth : '0');
          setUsdPerEth(typeof info.usdPerEth === 'number' ? info.usdPerEth : null);
        }
      })
      .catch(() => live && setLoggedIn(false));
    // Only for the "Signed in as" line; the form does not wait for it.
    fetch('/api/dashboard', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok || !live) return;
        const body = await res.json().catch(() => ({}));
        const mine = String(body?.account?.username || '').toLowerCase();
        if (live && mine) setPayerHandle(`@${mine}`);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [refSlug]);

  /**
   * The payer's Flizy wallet balances, from the same read the wallet page uses,
   * with Savings taken off: a payment cannot use Savings.
   */
  const loadBalances = useCallback(async () => {
    try {
      const [res, savings] = await Promise.all([fetch('/api/holdings', { cache: 'no-store' }), fetchSavings()]);
      if (!res.ok || !savings) throw new Error('unavailable');
      const body = await res.json();
      const tokens = Array.isArray(body?.holdings?.tokens) ? (body.holdings.tokens as Array<{ address?: string; balance?: string | null }>) : [];
      const of = (address: string | undefined) =>
        (address && tokens.find((t) => String(t.address || '').toLowerCase() === address.toLowerCase())?.balance) || '0';
      setBalances({
        ETH: spendable(String(body?.holdings?.native?.balance ?? '0'), 'ETH', savings),
        FLZ: spendable(of(FLZ_TOKEN), 'FLZ', savings),
        TUSD: spendable(of(listedBySymbol('TUSD')?.address), 'TUSD', savings),
      });
    } catch {
      // No balance shown is better than a wrong one; the payment still works.
      setBalances(null);
    }
  }, []);

  useEffect(() => {
    if (loggedIn && !self) void loadBalances();
  }, [loggedIn, self, loadBalances]);

  // FLZ is priced from its pool, in ETH; the dollar line multiplies through.
  useEffect(() => {
    if (asset !== 'FLZ' || flzEth != null || !loggedIn) return;
    fetch('/api/swap/quote?price=1&token=FLZ', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const px = Number(body?.price?.ethPerToken);
        if (Number.isFinite(px) && px > 0) setFlzEth(px);
      })
      .catch(() => undefined);
  }, [asset, flzEth, loggedIn]);

  function fillMax() {
    if (maxAmount == null || maxAmount <= 0 || balance == null) return;
    // Tokens go in full, as read; ETH rounds down so the reserve is kept.
    setAmount(asset === 'ETH' ? (Math.floor(maxAmount * 1e6) / 1e6).toString() : balance);
  }

  async function onReview(e: React.FormEvent) {
    e.preventDefault();
    if (!amountOk) {
      setMsg(t('pay.errAmount'));
      return;
    }
    if (quoting) return;
    setMsg('');
    setQuoting(true);
    try {
      const res = await fetch(`/api/pay/fee?ref=${encodeURIComponent(refSlug)}&asset=${asset}&amount=${encodeURIComponent(amount)}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(body.error || t('pay.errFee'));
        return;
      }
      setFee(body.fee ?? null);
      setStage('review');
    } catch {
      setMsg(t('pay.errFee'));
    } finally {
      setQuoting(false);
    }
  }

  async function onPay() {
    if ((needsPin && !pinReady(pin)) || busy) return;
    setBusy(true);
    setMsg('');
    setOk(false);
    try {
      const res = withEth && ethQuote
        ? await fetch('/api/pay/swap', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref: refSlug, amount, pin, asset, note, maxEth: ethQuote.maxEth }),
          })
        : await fetch('/api/pay/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ref: refSlug,
              amount,
              pin: needsPin ? pin : '',
              asset,
              note,
              ...(fee ? { feeUnits: fee.feeUnits, feeFromAmount: fee.feeFromAmount } : {}),
            }),
          });
      const body = await res.json().catch(() => ({}));
      // A wrong PIN is a 401 too; only a missing session (no code) means sign in.
      if (res.status === 401 && !body.code) {
        window.location.href = `/login?next=${encodeURIComponent(next)}`;
        return;
      }
      if (body.code === 'PIN_REQUIRED') setPinAsked(true);
      // The fee moved since review: show the new one; nothing was sent.
      if (res.status === 409 && body.fee) setFee(body.fee);
      if (!res.ok) {
        setMsg(body.error || t('pay.errPay'));
        return;
      }
      setOk(true);
      setPaidFee(body.fee ?? null);
      setExplorer(body.explorerUrl || '');
      setTxHash(typeof body.txHash === 'string' ? body.txHash : '');
      setTransferId(typeof body.transferId === 'string' ? body.transferId : '');
      setPin('');
      if (body.alreadySaved === true) setAlreadySaved(true);
      else setAlreadySaved(false);
    } catch {
      setMsg(t('pay.errPayRetry'));
    } finally {
      setBusy(false);
    }
  }

  const fromLabel = payerHandle ? t('pay.fromHandle', { handle: payerHandle }) : t('pay.fromYours');
  const paid = loggedIn && !self && ok;
  /** A signed-out visitor on a link that asks for an amount: the payment request layout. */
  const askView = loggedIn === false && Boolean(preset?.amount);

  return (
    <div lang={locale} className="fade-up mx-auto w-full max-w-[560px]">
      {/* Anyone can open a pay link, signed in or not, so the language is picked here too. */}
      <div className="mb-3 flex items-center justify-end gap-2">
        <GlobeIcon size={16} className="text-[#9a958c]" />
        <label htmlFor="pay-locale" className="sr-only">
          {t('account.language')}
        </label>
        <LanguageSelect id="pay-locale" value={locale} onChange={setLocale} className="!w-auto min-h-[44px] !py-2 font-sans text-[13.5px]" />
      </div>
      <div
        className="relative grid grid-cols-[minmax(0,1fr)] gap-5 overflow-hidden rounded-[18px] border border-[#3a3017] px-4 py-6 shadow-[0_24px_80px_rgba(0,0,0,0.45)] sm:px-6"
        style={CARD_BG}
      >
        {askView ? <CardArc /> : null}
        {paid ? (
          <PaidHeader amount={paidFee ? paidFee.sendHuman : amount} unit={unit} handle={handle} />
        ) : (
          <div className="relative flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className="m-0 font-mono text-[12px] uppercase tracking-[0.22em] text-sun">{askView ? t('pay.eyebrowRequest') : t('pay.eyebrowSendTo')}</p>
              <div className="mt-4 flex items-start gap-3.5">
                <span
                  className={`flex h-[58px] w-[58px] shrink-0 items-center justify-center rounded-full border bg-[#14110a] font-sans text-[28px] font-bold ${
                    askView ? 'border-[1.5px] border-sun text-white shadow-[0_0_18px_-6px_rgba(247,208,71,0.6)]' : 'border-[#5a4718] text-sun'
                  }`}
                >
                  {business?.logoUrl ? <img src={business.logoUrl} alt="" className="h-full w-full rounded-full object-cover" /> : '@'}
                </span>
                <div className="min-w-0">
                  <h1 className="m-0 break-words font-sans text-[26px] font-bold leading-tight text-white">{business?.name || displayName || handle}</h1>
                  {/* A business name is the owner's own words: the @username under it is the account it pays. */}
                  {(business || displayName) && username ? (
                    <p className="m-0 font-mono text-[13px] text-[#9a958c]">
                      <ProfileLink username={username} className="text-[#9a958c] no-underline">
                        @{username}
                      </ProfileLink>
                    </p>
                  ) : null}
                  <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[#1f6b45] bg-[#0f2a1d] px-2.5 py-1 font-sans text-[12px] text-[#3ddc84]">
                    <CheckDot />
                    {t('pay.flizyUser')}
                  </span>
                  {business ? (
                    <span className="ml-2 mt-2 inline-flex items-center rounded-full border border-sun/40 bg-sun-wash px-2.5 py-1 font-sans text-[12px] text-sun">
                      {business.category ? t('business.payChipCategory', { category: t(`business.category.${business.category}` as MessageKey) }) : t('business.payChip')}
                    </span>
                  ) : null}
                  {loggedIn && !self ? (
                    <p className="m-0 mt-2.5 font-mono text-[12.5px] leading-relaxed text-[#9a958c]">
                      {stage === 'edit' && payerHandle ? `${t('pay.signedInAs', { handle: payerHandle })} ` : ''}
                      {t('pay.fromYourWallet')}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
            {askView ? null : (
              <div className="hidden shrink-0 flex-col items-center gap-2 rounded-[14px] border border-[#3a3017] bg-[#14110a] px-4 pb-3 pt-4 min-[400px]:flex">
                <span className="flex h-[58px] w-[58px] items-center justify-center rounded-[10px] border border-[#5a4718] text-sun">
                  <QrGlyph />
                </span>
                <span className="font-mono text-[11.5px] text-sun">Flizy Pay</span>
              </div>
            )}
          </div>
        )}

        {self ? <p className="m-0 font-sans text-[13px] text-[#9a958c]">{t('pay.self')}</p> : null}

        {/*
          A link with an amount says what it asks for before anyone signs in, whether or
          not other wallets can pay it. The QR is this same link, for paying from a phone.
        */}
        {askView && preset?.amount ? (
          <div className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-[14px] border border-[#3a3017] bg-[#100f0d]/90 px-4 py-4 sm:px-5">
            <div className="min-w-0">
              <p className="m-0 font-mono text-[10.5px] uppercase tracking-[0.16em] text-[#b7b1a8] min-[400px]:text-[11px] min-[400px]:tracking-[0.22em]">{t('pay.amountRequested')}</p>
              <p className="m-0 mt-2 break-words font-sans text-[28px] font-bold leading-[1.1] min-[400px]:text-[32px]">
                <span className="text-white">{preset.amount}</span> <span className="text-sun">{symbolLabel(preset.asset)}</span>
              </p>
              {note ? <p className="m-0 mt-2 break-words font-sans text-[14px] text-[#b7b1a8]">{t('pay.forLabel')} {note}</p> : null}
            </div>
            <div className="flex flex-col items-center gap-2 border-l border-[#2e2a1e] pl-3 min-[400px]:pl-4">
              <AskQr />
              <span className="font-sans text-[12px] text-[#9a958c]">{t('pay.scanToPay')}</span>
            </div>
          </div>
        ) : null}

        {/*
          On an ask link, paying from the visitor's own wallet comes first, right under
          the amount: one tap connects the wallet, then they sign. No account needed.
          Only where the owner turned it on (accept_outside_pay); otherwise say so,
          rather than leave a payer looking for a button that is not there.
        */}
        {loggedIn === false && outsidePay && preset?.amount ? (
          <ExternalPay refSlug={refSlug} presetAmount={preset.amount} presetAsset={preset.asset} note={note} handle={handle} prominent />
        ) : null}
        {loggedIn === false && !outsidePay && preset?.amount ? (
          <p className="m-0 font-sans text-[13px] leading-relaxed text-[#9a958c]">{t('pay.noOutsidePay', { handle })}</p>
        ) : null}

        {loggedIn === false ? (
          <div className={askView ? 'grid grid-cols-2 gap-3' : 'grid gap-2'}>
            <Link
              href={`/login?next=${encodeURIComponent(next)}`}
              className={`btn ${outsidePay && preset?.amount ? 'btn-ghost' : 'btn-primary'} inline-flex items-center justify-center gap-2 text-center leading-tight !px-2 py-3 font-sans text-[14.5px] no-underline`}
            >
              {askView ? <LoginGlyph /> : null}
              {t('pay.logInToPay')}
            </Link>
            <Link
              href={`/signup?next=${encodeURIComponent(next)}`}
              className="btn btn-ghost inline-flex items-center justify-center gap-2 text-center leading-tight !px-2 py-3 font-sans text-[14.5px] no-underline"
            >
              {askView ? <UserPlusGlyph /> : null}
              {t('pay.createAccount')}
            </Link>
          </div>
        ) : null}

        {/* A plain pay link (no amount): the payer types it, below the sign-in buttons. */}
        {loggedIn === false && outsidePay && !preset?.amount ? (
          <ExternalPay refSlug={refSlug} presetAmount={null} presetAsset={preset?.asset ?? 'ETH'} note={note} handle={handle} />
        ) : null}

        {loggedIn && !self && !ok && stage === 'edit' ? (
          <form onSubmit={onReview} className="grid gap-5">
            {firstPay ? <FirstPayNote handle={handle} /> : null}
            {note ? (
              <p className="m-0 font-sans text-[13px] text-[#9a958c]">
                {t('pay.forLabel')} <span className="break-words text-white">{note}</span>
                <span className="block text-[11.5px]">{t('pay.noteBy')}</span>
              </p>
            ) : null}

            <div className="grid gap-3 rounded-[14px] border border-[#26262a] bg-[#0c0c0d] px-3.5 py-4">
              <div className="flex items-center justify-between gap-2">
                <p className="m-0 font-mono text-[13px] font-semibold uppercase tracking-[0.08em] text-white" id="pay-asset-label">
                  {t('pay.selectAsset')}
                </p>
                <span className="flex items-center gap-2 font-mono text-[12px] text-[#9a958c]">
                  {t('pay.balance', { amount: balance != null ? `${shown(balance, asset)} ${unit}` : '...' })}
                  <button type="button" aria-label={t('pay.refreshBalance')} className="inline-flex text-[#b7b1a8] hover:text-white" onClick={() => void loadBalances()}>
                    <RefreshIcon size={15} />
                  </button>
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2" role="group" aria-labelledby="pay-asset-label">
                {PAY_ASSETS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    aria-pressed={asset === opt}
                    onClick={() => setAsset(opt)}
                    className={`flex h-[54px] items-center justify-center gap-2.5 rounded-[10px] border font-sans text-[15px] font-semibold text-white transition-colors ${
                      asset === opt ? 'border-sun bg-[#2a210a]' : 'border-[#2a2b30] bg-[#111113] hover:border-[#3a3a3e]'
                    }`}
                  >
                    <AssetIcon asset={opt} size={30} />
                    {symbolLabel(opt)}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="font-mono text-[13px] font-semibold uppercase tracking-[0.08em] text-white" htmlFor="pay-amount">
                  {t('pay.amountLabel', { unit })}
                </label>
                <button
                  type="button"
                  className="rounded-full border border-sun/80 px-4 py-1 font-sans text-[13px] font-semibold text-sun disabled:opacity-40"
                  onClick={fillMax}
                  disabled={maxAmount == null || maxAmount <= 0}
                >
                  {t('pay.max')}
                </button>
              </div>
              <div className="flex h-[60px] items-center gap-3 rounded-[12px] border border-sun/70 bg-[#0c0c0d] pl-3 pr-3 shadow-[0_0_0_1px_rgba(247,208,71,0.08)]">
                <AssetIcon asset={asset} size={34} />
                <input
                  id="pay-amount"
                  className="h-full w-0 min-w-0 flex-1 bg-transparent font-sans text-[18px] text-white outline-none placeholder:text-[#4a4a4a]"
                  inputMode="decimal"
                  placeholder={PLACEHOLDER[asset]}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
                {dollars != null ? <span className="shrink-0 font-mono text-[13px] text-[#9a958c]">≈ {usd(dollars)}</span> : null}
                {amount ? (
                  <button
                    type="button"
                    aria-label={t('pay.clearAmount')}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#2a2a2c] text-[#b7b1a8] hover:text-white"
                    onClick={() => setAmount('')}
                  >
                    <CloseIcon size={14} />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-3 divide-x divide-[#26262a] rounded-[12px] border border-[#26262a] bg-[#0c0c0d] py-3.5">
              <div className="min-w-0 px-3">
                <p className="m-0 font-mono text-[11.5px] text-[#8d867c]">{t('pay.youSend')}</p>
                <p className="m-0 mt-1 truncate font-sans text-[16px] font-semibold text-white">
                  {amountOk ? shown(amount, asset) : '0'} {unit}
                </p>
                {dollars != null ? <p className="m-0 font-mono text-[11.5px] text-[#8d867c]">≈ {usd(dollars)}</p> : null}
              </div>
              <div className="min-w-0 px-3">
                <p className="m-0 font-mono text-[11.5px] text-[#8d867c]">{t('pay.to')}</p>
                <p className="m-0 mt-1.5 flex items-center gap-1.5 font-sans text-[14.5px] font-semibold text-white">
                  <span className="truncate">{handle}</span>
                  <CopyButton text={handle} label={t('pay.copyRecipient')} />
                </p>
              </div>
              <div className="min-w-0 px-3">
                <p className="m-0 font-mono text-[11.5px] text-[#8d867c]">{t('pay.network')}</p>
                <p className="m-0 mt-1.5 flex items-center gap-1.5 font-mono text-[13px] text-[#d9d4ca]">
                  <NetworkMark size={22} />
                  GIWA
                  <span title={t('pay.networkInfo')} className="inline-flex text-[#8d867c]">
                    <InfoIcon size={14} />
                  </span>
                </p>
              </div>
            </div>

            {msg ? <div className="alert alert-error text-sm">{msg}</div> : null}
            <button type="submit" className="btn btn-primary flex w-full items-center justify-center gap-2.5 py-4 font-sans text-[16px] font-semibold" disabled={!amountOk || quoting}>
              {quoting ? t('pay.checkingFee') : t('pay.reviewTo', { handle })}
              <ArrowRightIcon size={18} />
            </button>
          </form>
        ) : null}

        {loggedIn && !self && !ok && stage === 'review' ? (
          <div className="grid gap-4">
            {firstPay ? <FirstPayNote handle={handle} review /> : null}
            <div className="rounded-[14px] border border-[#26262a] bg-[#0c0c0d] px-4 pb-1 pt-4">
              <p className="m-0 pb-3 font-mono text-[14px] font-semibold uppercase tracking-[0.08em] text-white">{t('pay.reviewTitle')}</p>
              <dl className="m-0">
                <Row name={t('pay.to')} copyText={handle}>
                  {displayName ? `${displayName} ` : ''}
                  {handle}
                </Row>
                <Row name={t('pay.amount')} copyText={`${amount} ${unit}`}>
                  {amount} {unit}
                </Row>
                {fee && !withEth ? (
                  fee.feeFromAmount ? (
                    <>
                      <Row name={t('pay.fee')} info={t('pay.feeFromAmountInfo')}>
                        {t('pay.feeFromAmount', { fee: fee.feeHuman, unit: fee.label, rate: fee.feeText })}
                      </Row>
                      <Row name={t('pay.theyGet')}>
                        {fee.sendHuman} {fee.label}
                      </Row>
                    </>
                  ) : (
                    <>
                      <Row name={t('pay.fee')} info={t('pay.feeOnTopInfo')}>
                        {fee.feeHuman} {fee.label} ({fee.feeText})
                      </Row>
                      <Row name={t('pay.total')}>
                        {fee.totalHuman} {fee.label}
                      </Row>
                    </>
                  )
                ) : null}
                {note ? (
                  <Row name={t('pay.for')}>
                    <span className="break-words">{note}</span>
                  </Row>
                ) : null}
                <Row name={t('pay.from')}>
                  {fromLabel}
                </Row>
                {withEth && ethQuote ? (
                  <Row name={t('pay.youPay')}>
                    {t('pay.upToEth', { amount: ethQuote.maxEth })}
                  </Row>
                ) : null}
                <Row name={t('pay.network')}>
                  <span className="inline-flex items-center justify-end gap-2">
                    <NetworkMark size={20} />
                    {NETWORK}
                  </span>
                </Row>
                <Row name={t('pay.networkFee')} info={t('pay.networkFeeInfo')} last>
                  {t('pay.networkFeeValue')}
                </Row>
              </dl>
            </div>

            {asset !== 'ETH' ? (
              <label className="flex cursor-pointer items-start gap-3.5 rounded-[14px] border border-[#5a4718] bg-[#14110a] px-4 py-4">
                <input
                  type="checkbox"
                  className="mt-1 h-[18px] w-[18px] shrink-0 accent-sun"
                  checked={withEth}
                  disabled={busy}
                  onChange={(e) => (e.target.checked ? void quoteWithEth() : (setWithEth(false), setEthQuote(null)))}
                />
                <span className="font-sans">
                  <span className="block text-[15px] text-white">{t('pay.withEth')}</span>
                  <span className="mt-1 block text-[13.5px] leading-relaxed text-[#9a958c]">
                    {t('pay.withEthText', { handle, amount, unit })}
                  </span>
                </span>
              </label>
            ) : null}

            {needsPin ? (
              <PinField id="pay-pin" value={pin} onChange={setPin} />
            ) : txPin.required ? (
              <p className="text-sm text-muted">{t('pay.quickSend', { amount: quickSendEth })}</p>
            ) : null}
            {msg ? <div className="alert alert-error text-sm">{msg}</div> : null}
            <div className="grid grid-cols-[auto_1fr] gap-3">
              <button
                type="button"
                className="btn btn-ghost px-7 py-4 font-sans text-[15px] sm:px-12"
                disabled={busy}
                onClick={() => {
                  setPin('');
                  setMsg('');
                  setWithEth(false);
                  setEthQuote(null);
                  setFee(null);
                  setStage('edit');
                }}
              >
                {t('pay.back')}
              </button>
              <button
                type="button"
                className="btn btn-primary flex items-center justify-center gap-2 whitespace-nowrap py-4 font-sans text-[15px] font-semibold"
                disabled={busy || (needsPin && !pinReady(pin))}
                onClick={() => void onPay()}
              >
                {busy ? t('pay.paying') : t('pay.confirm', { amount: fee && !withEth ? fee.totalHuman : amount, unit })}
                {busy ? null : <ArrowRightIcon size={18} />}
              </button>
            </div>
          </div>
        ) : null}

        {paid ? (
          <div className="grid gap-4">
            <div className="rounded-[14px] border border-[#26262a] bg-[#0c0c0d] px-3.5 pb-1 pt-2">
              <dl className="m-0">
                <Row name={t('pay.to')} copyText={handle}>
                  {handle}
                </Row>
                <Row name={t('pay.amount')} copyText={`${paidFee ? paidFee.sendHuman : amount} ${unit}`}>
                  <span className="block">
                    {paidFee ? paidFee.sendHuman : amount} {unit}
                  </span>
                  {dollars != null ? <span className="block font-mono text-[12px] text-[#8d867c]">≈ {usd(dollars)}</span> : null}
                </Row>
                <Row name={t('pay.from')} copyText={fromLabel}>
                  {fromLabel}
                </Row>
                <Row name={t('pay.network')} copyText={NETWORK}>
                  <span className="inline-flex items-center justify-end gap-2">
                    <NetworkMark size={20} />
                    {NETWORK}
                  </span>
                </Row>
                {txHash ? (
                  <Row name={t('pay.transaction')} href={explorer || undefined} last>
                    <span className="font-mono">{shortHash(txHash)}</span>
                  </Row>
                ) : null}
              </dl>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {explorer ? (
                <a
                  href={explorer}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-center gap-2 rounded-[10px] border border-sun/70 py-3 font-sans text-[14.5px] font-semibold text-sun no-underline hover:bg-[#1c180c]"
                >
                  <ExternalLinkIcon size={17} />
                  {t('pay.viewOnExplorer')}
                </a>
              ) : null}
              {transferId ? (
                <ShareReceiptButton
                  transferId={transferId}
                  wide
                  className="flex w-full items-center justify-center gap-2 rounded-[10px] border border-sun/70 py-3 font-sans text-[14.5px] font-semibold text-sun hover:bg-[#1c180c] disabled:opacity-60"
                />
              ) : null}
            </div>

            {justSaved ? (
              <div className="alert alert-ok text-sm">{t('pay.saved', { handle })}</div>
            ) : !alreadySaved && !saveSkipped ? (
              <div className="grid gap-4 rounded-[14px] border border-[#3a3017] bg-[#14110a] px-4 py-5">
                <div>
                  <p className="m-0 font-sans text-[16px] font-semibold text-white">{t('pay.saveTitle', { handle })}</p>
                  <p className="m-0 mt-0.5 font-sans text-[13.5px] text-[#9a958c]">{t('pay.saveText')}</p>
                </div>
                <div className="grid gap-2">
                  <label className="font-mono text-[12px] font-semibold uppercase tracking-[0.1em] text-[#b7b1a8]" htmlFor="save-password">
                    {t('pay.password')}
                  </label>
                  <div className="flex h-[52px] items-center gap-3 rounded-[10px] border border-[#2a2b30] bg-[#0c0c0d] px-3.5 focus-within:border-sun/70">
                    <span className="text-[#8d867c]">
                      <LockGlyph />
                    </span>
                    <input
                      id="save-password"
                      className="h-full min-w-0 flex-1 bg-transparent font-sans text-[14px] text-white outline-none placeholder:text-[#6a6a6a]"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder={t('pay.passwordPh')}
                      value={savePassword}
                      onChange={(e) => setSavePassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? t('pay.hidePassword') : t('pay.showPassword')}
                      aria-pressed={showPassword}
                      className="inline-flex text-[#b7b1a8] hover:text-white"
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      <EyeIcon size={18} />
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary w-full py-3.5 font-sans font-semibold"
                  disabled={saving || !savePassword}
                  onClick={async () => {
                    setSaving(true);
                    setMsg('');
                    try {
                      const res = await fetch('/api/pay/save', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ref: refSlug, password: savePassword }),
                      });
                      const body = await res.json().catch(() => ({}));
                      if (!res.ok) throw new Error(body.error || t('pay.errSave'));
                      setAlreadySaved(true);
                      setJustSaved(true);
                      setSavePassword('');
                    } catch (err) {
                      setMsg(err instanceof Error ? err.message : t('pay.errSave'));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? t('pay.saving') : t('pay.saveFor', { handle })}
                </button>
                <button type="button" className="btn btn-ghost w-full py-3.5 font-sans" disabled={saving} onClick={() => setSaveSkipped(true)}>
                  {t('pay.skip')}
                </button>
                {msg ? <div className="alert alert-error text-sm">{msg}</div> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {askView && outsidePay ? <AskPoints /> : null}
    </div>
  );
}

/** The success header: a lit check and what was sent. */
/** The fee as GET /api/pay/fee and /api/pay/execute describe it (web/lib/payFee.ts feeView). */
type PayFeeView = {
  feeUnits: string;
  feeText: string;
  feeHuman: string;
  sendHuman: string;
  totalHuman: string;
  feeFromAmount: boolean;
  label: string;
};

function PaidHeader({ amount, unit, handle }: { amount: string; unit: string; handle: string }) {
  const { t } = useLocale();
  return (
    <div className="grid justify-items-center gap-2 pt-1 text-center">
      <span className="relative flex h-[86px] w-[86px] items-center justify-center rounded-full bg-[#0f2a1d] shadow-[0_0_40px_rgba(61,220,132,0.22)]" aria-hidden>
        <span className="flex h-[66px] w-[66px] items-center justify-center rounded-full border-[3px] border-[#3ddc84]">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#3ddc84" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </span>
      </span>
      <h1 className="m-0 font-sans text-[28px] font-bold text-white">{t('pay.paidTitle')}</h1>
      <p className="m-0 font-sans text-[16px] text-[#b7b1a8]">{t('pay.paidText', { amount, unit, handle })}</p>
    </div>
  );
}

/** One line of the review or the paid list: a name, the value, and a copy or open button. */
function Row({
  name,
  children,
  copyText,
  href,
  info,
  last = false,
}: {
  name: string;
  children: ReactNode;
  copyText?: string;
  href?: string;
  info?: string;
  last?: boolean;
}) {
  const { t } = useLocale();
  return (
    <div className={`flex items-center gap-3 py-3.5 ${last ? '' : 'border-b border-[#1f1f22]'}`}>
      <dt className="w-[108px] shrink-0 font-sans text-[14.5px] text-[#9a958c]">{name}</dt>
      <dd className="m-0 min-w-0 flex-1 text-right font-sans text-[15px] text-white">{children}</dd>
      {copyText ? <CopyButton text={copyText} label={t('pay.copyField', { field: name.toLowerCase() })} /> : null}
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" aria-label={t('pay.openOnExplorer')} className="inline-flex shrink-0 text-[#d9d4ca] hover:text-white">
          <ExternalLinkIcon size={18} />
        </a>
      ) : null}
      {info ? (
        <span title={info} className="inline-flex shrink-0 text-[#9a958c]">
          <InfoIcon size={18} />
        </span>
      ) : null}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? t('pay.copied') : label}
      className={`inline-flex shrink-0 ${copied ? 'text-[#3ddc84]' : 'text-[#9a958c] hover:text-white'}`}
      onClick={() => {
        copy(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      <CopyIcon size={17} />
    </button>
  );
}

function FirstPayNote({ handle, review = false }: { handle: string; review?: boolean }) {
  const { t } = useLocale();
  return (
    <div className="rounded-[12px] border border-[#5a4718] bg-[#1c1608] px-4 py-3 font-sans text-[13px] leading-relaxed text-[#e0b070]">
      {t('pay.firstPay', { handle })} {review ? t('pay.firstPayReview') : t('pay.firstPayEdit')}
    </div>
  );
}

/** ETH, FLZ and tUSD marks. ETH is drawn; the tokens use their listed logos. */
function AssetIcon({ asset, size }: { asset: PayAsset; size: number }) {
  if (asset === 'ETH') {
    return (
      <span
        className="flex shrink-0 items-center justify-center rounded-full border border-[#3a3a3e] bg-[#1c1c1f] text-[#e6e6e6]"
        style={{ width: size, height: size }}
      >
        <EthDiamondIcon size={Math.round(size * 0.55)} />
      </span>
    );
  }
  const logo = asset === 'TUSD' ? listedBySymbol('TUSD')?.logo : '/tokens/flz.svg';
  return <img src={logo || '/tokens/flz.svg'} alt="" width={size} height={size} className="shrink-0 rounded-full" />;
}

/** GIWA's wave in a gold ring. */
function NetworkMark({ size }: { size: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full border border-[#5a4718] bg-[#14110a] text-sun"
      style={{ width: size, height: size }}
    >
      <GiwaMarkIcon size={Math.round(size * 0.58)} />
    </span>
  );
}

function CheckDot() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** A QR code inside scan corners, for the Flizy Pay tile. */
function QrGlyph() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <path d="M3 11V5a2 2 0 012-2h6M29 3h6a2 2 0 012 2v6M37 29v6a2 2 0 01-2 2h-6M11 37H5a2 2 0 01-2-2v-6" />
      <rect x="10" y="10" width="8" height="8" rx="1.2" />
      <rect x="22" y="10" width="8" height="8" rx="1.2" />
      <rect x="10" y="22" width="8" height="8" rx="1.2" />
      <path d="M22 22h3v3M30 22v8h-4M22 28v2" />
    </svg>
  );
}

function LockGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 018 0v3" />
      <circle cx="12" cy="15.5" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** One gold line sweeping down the card's top right, behind the content. Drawn, so it stays sharp. */
function CardArc() {
  return (
    <svg aria-hidden viewBox="0 0 240 260" preserveAspectRatio="none" className="pointer-events-none absolute right-0 top-0 h-[260px] w-[46%]">
      <defs>
        <linearGradient id="pay-arc" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#f7d047" stopOpacity="0" />
          <stop offset="0.6" stopColor="#f7d047" stopOpacity="0.85" />
          <stop offset="1" stopColor="#f7d047" stopOpacity="0.5" />
        </linearGradient>
        <radialGradient id="pay-glow" cx="1" cy="0" r="1">
          <stop offset="0" stopColor="#f7d047" stopOpacity="0.14" />
          <stop offset="1" stopColor="#f7d047" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="240" height="260" fill="url(#pay-glow)" />
      <path d="M40 260 C 70 150, 140 40, 240 4" fill="none" stroke="url(#pay-arc)" strokeWidth="5" opacity="0.35" style={{ filter: 'blur(3px)' }} />
      <path d="M40 260 C 70 150, 140 40, 240 4" fill="none" stroke="url(#pay-arc)" strokeWidth="1.4" />
    </svg>
  );
}

/**
 * The ask link itself as a QR, for paying from a phone wallet. Encodes the page's
 * own address (the same link that was shared), drawn after mount; until then, or
 * if drawing fails, the frame stays empty rather than showing a wrong code.
 */
function AskQr() {
  const { t } = useLocale();
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const QR = await import('qrcode');
        if (cancelled || !ref.current) return;
        await QR.toCanvas(ref.current, window.location.href, {
          width: 160,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#0a0a0a', light: '#f5f5f5' },
        });
      } catch {
        // Leave the frame empty: no code is better than a wrong one.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <span className="block rounded-[12px] border-[1.5px] border-sun p-[5px] shadow-[0_0_18px_-6px_rgba(247,208,71,0.6)]">
      <canvas ref={ref} width={160} height={160} className="block !h-[72px] !w-[72px] rounded-[6px] bg-[#f5f5f5]" aria-label={t('pay.qrLabel')} />
    </span>
  );
}

/** What External pay is, in three lines, under the card. */
function AskPoints() {
  const { t } = useLocale();
  const points: { icon: ReactNode; title: string; text: string }[] = [
    { icon: <ShieldGlyph />, title: t('pay.pointDirect'), text: t('pay.pointDirectText') },
    { icon: <BoltGlyph />, title: t('pay.pointSecure'), text: t('pay.pointSecureText') },
    { icon: <LayersGlyph />, title: t('pay.pointTestnet'), text: t('pay.pointTestnetText') },
  ];
  return (
    <div className="mt-8 grid grid-cols-3 px-1">
      {points.map((p, i) => (
        <div key={p.title} className={`min-w-0 px-2.5 sm:px-4 ${i > 0 ? 'border-l border-[#2a2a2e]' : ''}`}>
          <span className="text-sun">{p.icon}</span>
          <p className="m-0 mt-2.5 font-sans text-[13.5px] font-semibold leading-tight text-white">{p.title}</p>
          <p className="m-0 mt-1 font-sans text-[12.5px] leading-snug text-[#9a958c]">{p.text}</p>
        </div>
      ))}
    </div>
  );
}

function LoginGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="M10 16l4-4-4-4M14 12H4" />
    </svg>
  );
}

function UserPlusGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" />
    </svg>
  );
}

function ShieldGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 2.8l7.5 2.8v5.6c0 4.7-3.2 8.6-7.5 10-4.3-1.4-7.5-5.3-7.5-10V5.6z" />
      <path d="M8.6 12.1l2.4 2.4 4.6-4.8" />
    </svg>
  );
}

function BoltGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 2.5L4.5 13.5H12l-1 8 8.5-11H12z" />
    </svg>
  );
}

function LayersGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 4l8 4.5-8 4.5-8-4.5L12 4z" />
      <path d="M4 12.5l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5" />
    </svg>
  );
}

'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  TOKEN_FILTERS,
  TOKEN_VIEWS,
  isTokenFilter,
  tokensForFilter,
  type DiscoveryToken,
  type TokenFilterId,
} from '../lib/tokenDiscovery';
import { formatEthDisplay } from '../lib/tokenFormat';
import { useComingSoon } from './ComingSoon';
import { CopyTradePanel } from './CopyTradePanel';
import { useFeatures } from './FeaturesProvider';
import { AmmoraTokens, ammoraUiEnabled } from './AmmoraTokens';
import { VerifiedMark } from './VerifiedMark';
import { tokenLogo } from '../lib/tokenLogos';
import { LISTED_TOKENS, symbolLabel } from '../lib/listedTokens';
import { useLocale } from './LocaleProvider';
import type { MessageKey } from '../lib/i18n/messages';
import {
  ArrowRightIcon,
  ChevronDownIcon,
  EthDiamondIcon,
  FlameIcon,
  GiwaMarkIcon,
  SearchIcon,
} from './ExploreIcons';

/**
 * Tokens: the GIWA market, the filtered lists, copy trade, and the Ammora
 * launches view.
 *
 * Discover is the landing: what trades on GIWA today and how to trade it. The
 * filters rank the listed tokens. Every figure is the pool's own, in ETH:
 * there is no dollar price on GIWA Sepolia, so none is shown.
 */

type TabId = 'discover' | 'copy' | 'ammora' | TokenFilterId;

const [DISCOVER, COPY] = TOKEN_VIEWS;
const TABS: Array<{ id: TabId; label: string }> = [DISCOVER, COPY, ...TOKEN_FILTERS];
/** The watchlist is part of the token social layer, hidden while it is paused. */
const SOCIAL_TABS: readonly string[] = ['watchlist'];

/** The launches screen opens on this row, in this order. The rest stay one scroll away. */
const AMMORA_PILLS: TabId[] = ['trending', 'ammora', 'gainers', 'new', 'discover', 'copy', 'held', 'verified', 'watchlist'];

function sectionTabs(ammoraOn: boolean): TabId[] {
  const ids: TabId[] = [];
  for (const item of TABS) {
    ids.push(item.id);
    if (ammoraOn && item.id === 'trending') ids.push('ammora');
  }
  return ids;
}

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/** A section's name in the reader's language: tokens.filter.<id>, the English of TOKEN_FILTERS and TOKEN_VIEWS. */
function tabLabel(id: TabId, pills: boolean, t: T): string {
  if (id === 'ammora') return t('tokens.ammora');
  if (pills && id === 'gainers') return t('tokens.topGainers');
  if (pills && id === 'new') return t('tokens.newListings');
  return t(`tokens.filter.${id}` as MessageKey);
}

const HERO_SLIDES = 2;

/** Arrows kept out of the source as literals; see the ASCII rule for this repo. */
const UP = String.fromCharCode(0x25b2);
const DOWN = String.fromCharCode(0x25bc);

/** A number and its unit. ETH is drawn as the diamond, where a dollar sign would go. */
type Figure = { value: string; unit: 'ETH' | 'FLZ' | null };

/** One row on the list: a listed token, or ETH, which is the pool's other side. */
type Row = {
  symbol: string;
  name: string;
  verified: boolean;
  /** The price and the unit it is counted in. */
  price: Figure;
  /** Percent change over 24 hours, null when nothing traded. */
  change: number | null;
  /** Swaps in the last 24 hours, null when they could not be read. */
  trades: number | null;
  spark: number[];
  /** Two figures for the middle of the row, each named by its message key. */
  stats: Array<Figure & { label: MessageKey }>;
  href: string | null;
  /** The swap screen with this token as the one being bought. */
  trade: string;
};

function eth(raw: string | null | undefined): Figure {
  // From 1 up, two decimals, and one from 100 up, where more digits are noise;
  // small prices keep theirs.
  const n = Number(raw);
  const v =
    Number.isFinite(n) && n >= 1
      ? n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 1 : 2 })
      : formatEthDisplay(raw ?? null);
  return v ? { value: v, unit: 'ETH' } : { value: '-', unit: null };
}

function flzRow(t: DiscoveryToken): Row {
  return {
    symbol: t.symbol,
    name: t.symbol === 'FLZ' ? 'Flizy' : t.name,
    verified: t.verified,
    price: eth(t.priceEth),
    change: t.change24hPct ?? null,
    trades: t.trades24h ?? null,
    spark: t.spark || [],
    stats: [
      { ...eth(t.marketCapEth), label: 'tokens.marketCap' },
      { ...eth(t.liquidityEth), label: 'tokens.liquidity' },
    ],
    href: `/dashboard/explore/tokens/${t.symbol.toLowerCase()}`,
    trade: '/dashboard/swap?from=ETH&to=FLZ',
  };
}

/** A listed token opens by its contract, and Trade opens the swap on its ETH pair. */
function listedRow(t: DiscoveryToken, address: string): Row {
  return {
    ...flzRow(t),
    href: `/dashboard/explore/tokens/${address}`,
    trade: `/dashboard/swap?from=ETH&to=${encodeURIComponent(t.symbol)}`,
  };
}

/**
 * ETH priced against FLZ from the same pool: its move is the inverse of FLZ's,
 * and its sparkline is the same 24-hour line turned over.
 */
function ethRow(flz: DiscoveryToken): Row {
  const per = Number(flz.flzPerEth);
  const flzChange = flz.change24hPct ?? null;
  const change =
    flzChange != null && Number.isFinite(flzChange) && flzChange > -100 ? 100 / (1 + flzChange / 100) - 100 : null;
  return {
    symbol: 'ETH',
    name: 'Ethereum',
    verified: true,
    price:
      Number.isFinite(per) && per > 0
        ? { value: per.toLocaleString('en-US', { maximumFractionDigits: 2 }), unit: 'FLZ' }
        : { value: '-', unit: null },
    change,
    // Every FLZ trade is an ETH trade on the same pool.
    trades: flz.trades24h ?? null,
    spark: (flz.spark || []).filter((v) => v > 0).map((v) => 1 / v),
    stats: [
      // The pool prices ETH in FLZ. It does not give ETH a market cap.
      { value: '-', unit: null, label: 'tokens.marketCap' },
      { ...eth(flz.liquidityEth), label: 'tokens.inPool' },
    ],
    href: null,
    trade: '/dashboard/swap?from=FLZ&to=ETH',
  };
}

export function ExploreTokens() {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() || '';
  const [comingSoon, comingSoonNote] = useComingSoon();
  const { t } = useLocale();
  // Read inside the load without making a language change fetch the list again.
  const tRef = useRef(t);
  tRef.current = t;
  const view = search.get('view');
  const requested = search.get('f') || '';
  const ammoraOn = ammoraUiEnabled();
  const { tokenSocial } = useFeatures();
  const tab: TabId =
    view === 'copy'
      ? 'copy'
      : view === 'ammora' && ammoraOn
        ? 'ammora'
        : isTokenFilter(requested) && (tokenSocial || !SOCIAL_TABS.includes(requested))
          ? requested
          : 'discover';
  const [tokens, setTokens] = useState<DiscoveryToken[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [slide, setSlide] = useState(0);

  useEffect(() => {
    if (tab === 'copy' || tab === 'ammora') return;
    let cancelled = false;
    // The last list this browser saw, at once; the fresh one replaces it below.
    const cached = readListCache();
    if (cached) setTokens((current) => current ?? cached);
    (async () => {
      setError('');
      try {
        const res = await fetch('/api/tokens');
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setError(body.error || tRef.current('tokens.errLoad'));
        else {
          const fresh: DiscoveryToken[] = Array.isArray(body.tokens) ? body.tokens : [];
          setTokens(fresh);
          writeListCache(fresh);
        }
      } catch {
        if (!cancelled) setError(tRef.current('tokens.errLoad'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab]);

  function setTab(next: TabId) {
    const params = new URLSearchParams(search.toString());
    params.set('s', 'tokens');
    params.delete('view');
    params.delete('f');
    if (next === 'copy') params.set('view', 'copy');
    else if (next === 'ammora') params.set('view', 'ammora');
    else if (next !== 'discover') params.set('f', next);
    const q = params.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }

  const rows = useMemo(() => {
    if (tab === 'copy') return [];
    if (tab === 'ammora') return [];
    const list = tokens || [];
    const base = tab === 'discover' ? list.filter((t) => t.priceEth != null) : tokensForFilter(tab, list).tokens;
    const out = base.map((t) => (t.address ? listedRow(t, t.address) : flzRow(t)));
    const flz = list.find((t) => t.symbol === 'FLZ');
    if (tab === 'discover' && flz && flz.flzPerEth) out.push(ethRow(flz));
    const q = query.trim().toLowerCase();
    return q ? out.filter((r) => r.symbol.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)) : out;
  }, [tokens, tab, query]);

  const filterEmpty = tab !== 'discover' && tab !== 'copy' && tab !== 'ammora' ? t(`tokens.empty.${tab}` as MessageKey) : '';

  return (
    <div className="!mt-[9px] grid w-full grid-cols-[minmax(0,1fr)] gap-[12px]">
      <TokenSectionNav tab={tab} ammoraOn={ammoraOn} social={tokenSocial} onSelect={setTab} />

      {tab === 'copy' ? <CopyTradePanel /> : null}

      {tab === 'ammora' ? <AmmoraTokens /> : null}

      {tab === 'discover' ? <Hero slide={slide} setSlide={setSlide} /> : null}

      {tab !== 'copy' && tab !== 'ammora' ? (
        <>
          <div className="flex gap-[9px]">
            <label className="flex h-[36px] min-w-0 flex-1 items-center gap-[11px] rounded-[5px] border border-[#2a2b30] bg-[#0d0d0e] px-[11px] focus-within:border-sun/60">
              <SearchIcon size={15} className="shrink-0 text-[#d6d6d6]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('tokens.searchPh')}
                aria-label={t('tokens.search')}
                className="min-w-0 flex-1 bg-transparent font-sans text-[10.5px] text-white outline-none placeholder:text-[#8a8a8f]"
              />
            </label>
            <button
              type="button"
              onClick={() => comingSoon(t('tokens.otherChains'))}
              aria-label={t('tokens.chainAria')}
              className="flex h-[36px] w-[96px] shrink-0 items-center gap-[9px] rounded-[5px] border border-[#2a2b30] bg-[#0d0d0e] pl-[11px] pr-[10px] font-sans text-[10.5px] text-white"
            >
              <GiwaMarkIcon size={16} />
              <span className="flex-1 text-left">GIWA</span>
              <ChevronDownIcon size={11} className="text-[#d9d9d9]" />
            </button>
          </div>

          <div className="mt-[8px] flex items-end justify-between gap-[10px]">
            <div className="min-w-0">
              <h2 className="m-0 flex items-center gap-[8px] font-sans text-[15px] font-bold text-white">
                <FlameIcon size={18} />
                {tab === 'discover' ? t('tokens.onGiwa') : tabLabel(tab, false, t)}
              </h2>
              <p className="m-0 mt-[4px] font-sans text-[10.4px] text-[#a9a9a9]">
                {tab === 'discover' ? t('tokens.onGiwaSub') : t(`tokens.helper.${tab}` as MessageKey)}
              </p>
            </div>
            {tab === 'discover' ? (
              <button
                type="button"
                onClick={() => setTab('trending')}
                className="hit-y-44 flex h-[26px] shrink-0 items-center gap-[9px] rounded-[5px] border border-[#3a3b40] bg-[#0f0f10] px-[10px] font-sans text-[9.6px] text-[#ececec] hover:text-white"
              >
                {t('tokens.viewAll')}
                <ArrowRightIcon size={11} strokeWidth={1.8} />
              </button>
            ) : null}
          </div>

          {/* A list already on screen (kept from the last visit) stays; the error shows only with nothing to show. */}
          {error && tokens === null ? <p className="alert alert-error m-0">{error}</p> : null}
          {tokens === null && !error ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-[5px]" aria-busy="true">
              {KNOWN_TOKENS.map((k, i) => (
                <TokenRowPending key={k.symbol} rank={i + 1} symbol={k.symbol} name={k.name} verified={k.verified} />
              ))}
            </div>
          ) : null}
          {tokens !== null && rows.length === 0 && !error ? (
            <p className="m-0 rounded-[6px] border border-[#1f1f22] bg-[#0c0c0d] px-[14px] py-[14px] font-sans text-[10px] text-[#a9a9a9]">
              {query.trim() ? t('tokens.noMatch') : filterEmpty || t('tokens.empty.trending')}
            </p>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-[5px]">
            {rows.map((row, i) => (
              <TokenRow key={row.symbol} rank={i + 1} row={row} />
            ))}
          </div>

          {tab === 'discover' ? <GiwaCard /> : null}
        </>
      ) : null}
      {comingSoonNote}
    </div>
  );
}

function TokenSectionNav({
  tab,
  ammoraOn,
  social,
  onSelect,
}: {
  tab: TabId;
  ammoraOn: boolean;
  social: boolean;
  onSelect: (id: TabId) => void;
}) {
  const { t } = useLocale();
  const pills = tab === 'ammora';
  const items = (pills ? AMMORA_PILLS : sectionTabs(ammoraOn)).filter((id) => social || !SOCIAL_TABS.includes(id));
  return (
    <div
      className={
        pills
          ? '-mx-4 flex gap-[8px] overflow-x-auto px-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
          : '-mx-4 flex overflow-x-auto border-b border-[#2a2b30] px-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      }
      role="tablist"
      aria-label={t('tokens.sectionAria')}
    >
      {items.map((id) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelect(id)}
            className={
              pills
                ? `hit-y-44 inline-flex h-[32px] shrink-0 items-center rounded-full border px-[13px] font-sans text-[12px] font-medium ${
                    active
                      ? id === 'ammora'
                        ? 'border-transparent bg-[#6e2c72] text-white'
                        : 'border-transparent bg-[#f7d043] text-[#1a1405]'
                      : 'border-[#2a2b30] bg-[#141416] text-[#d4d4d4]'
                  }`
                : `hit-y-44 relative -mb-px h-[27px] shrink-0 whitespace-nowrap px-[10px] pb-[4px] font-sans text-[10px] ${
                    active ? 'font-semibold text-sun' : 'text-[#bdbdbd] hover:text-white'
                  }`
            }
          >
            {tabLabel(id, pills, t)}
            {!pills && active ? <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-sun" aria-hidden /> : null}
          </button>
        );
      })}
    </div>
  );
}

function Hero({ slide, setSlide }: { slide: number; setSlide: (n: number) => void }) {
  const { t } = useLocale();
  const first = slide === 0;
  const [easyBefore, easyAfter] = t('tokens.hero1b').split('{easy}');
  const [liveBefore, liveAfter] = t('tokens.hero2b').split('{live}');
  return (
    <section
      className="relative h-[214px] overflow-hidden rounded-[6px] border border-[#3a3017]"
      style={{ background: 'linear-gradient(120deg, #15120a 0%, #0e0d0a 60%, #0c0b09 100%)' }}
    >
      <div className="absolute inset-y-0 right-0 w-[167px]">
        <Image src="/explore/tokens-hero.png" alt="" fill sizes="167px" className="object-cover" priority />
        <span
          className="absolute inset-y-0 left-0 w-[40px]"
          style={{ background: 'linear-gradient(90deg, #120f09 0%, rgba(18,15,9,0) 100%)' }}
          aria-hidden
        />
      </div>
      <div className="relative flex h-full flex-col pl-[15px] pr-[12px] pt-[16px]">
        <span className="flex h-[21px] w-fit items-center gap-[7px] rounded-full border border-[#5a4a1c] bg-[#14110a] px-[9px] font-mono text-[8.2px] uppercase tracking-[0.12em] text-white">
          <GiwaMarkIcon size={12} />
          {t('tokens.giwaChain')}
        </span>
        <h2 className="m-0 mt-[12px] max-w-[210px] font-sans text-[21.5px] font-bold leading-[24.5px] text-white">
          {first ? (
            <>
              {t('tokens.hero1')} <br />
              {easyBefore}
              <span className="text-sun">{t('tokens.hero1easy')}</span>
              {easyAfter}
            </>
          ) : (
            <>
              {t('tokens.hero2')} <br />
              {liveBefore}
              <span className="text-sun">{t('tokens.hero2live')}</span>
              {liveAfter}
            </>
          )}
        </h2>
        <p className="m-0 mt-[8px] max-w-[190px] font-sans text-[11px] leading-[15px] text-[#cfcfcf]">
          {first
            ? t('tokens.hero1text')
            : t('tokens.hero2text')}
        </p>
        <Link
          href={first ? '/dashboard/swap' : '/dashboard/explore/tokens/flz'}
          className="btn-sun mt-auto mb-[25px] h-[32px] w-fit gap-[9px] rounded-[5px] px-[13px] font-sans text-[11px] font-bold no-underline"
        >
          {first ? t('tokens.swapTokens') : t('tokens.openFlz')}
          <ArrowRightIcon size={13} strokeWidth={2.2} />
        </Link>
      </div>
      <div className="absolute bottom-[9px] left-1/2 flex -translate-x-1/2 gap-[5px]">
        {Array.from({ length: HERO_SLIDES }, (_, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setSlide(i)}
            aria-label={t('common.slide', { n: String(i + 1) })}
            aria-current={slide === i}
            className={`h-[6px] rounded-full ${slide === i ? 'w-[8px] bg-sun' : 'w-[6px] bg-[#5c5c60]'}`}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * The last token list this browser saw, so a return visit shows real rows at
 * once while the fresh list loads. Public pool figures only: the account's
 * stars are dropped before it is kept. Storage can be blocked or cleared;
 * then the page simply waits for the list as before.
 */
const LIST_CACHE_KEY = 'flizy.explore.tokens.v1';

function readListCache(): DiscoveryToken[] | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LIST_CACHE_KEY) || 'null');
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 50) return null;
    const ok = parsed.every((t) => t && typeof t.symbol === 'string' && typeof t.name === 'string');
    return ok ? (parsed as DiscoveryToken[]) : null;
  } catch {
    return null;
  }
}

function writeListCache(tokens: DiscoveryToken[]) {
  try {
    window.localStorage.setItem(LIST_CACHE_KEY, JSON.stringify(tokens.map(({ watched: _watched, ...rest }) => rest)));
  } catch {
    // Storage full or blocked: the next visit waits for the list, nothing else.
  }
}

/** The tokens Flizy lists, known before any figure arrives: FLZ first, as the list orders them. */
const KNOWN_TOKENS: Array<{ symbol: string; name: string; verified: boolean }> = [
  { symbol: 'FLZ', name: 'Flizy', verified: true },
  ...LISTED_TOKENS.map((t) => ({ symbol: symbolLabel(t.symbol), name: t.name, verified: t.verified })),
];

/** A listed token's row before its figures arrive: name and logo now, figures as placeholders. */
function TokenRowPending({ rank, symbol, name, verified }: { rank: number; symbol: string; name: string; verified: boolean }) {
  const bar = (w: string) => <span className={`block h-[7px] ${w} animate-pulse rounded-[2px] bg-[#1f2024]`} aria-hidden />;
  return (
    <article className="flex h-[38.5px] min-w-0 items-center gap-[6px] rounded-[6px] border border-[#23242a] bg-[#0d0d0e] pl-[7px] pr-[5px]">
      <span className={ROW_GRID}>
        <span className="text-center font-sans text-[9.5px] font-semibold text-white">{rank}</span>
        <TokenLogo symbol={symbol} />
        <span className="min-w-0">
          <span className="flex items-center gap-[3px] font-sans text-[9.6px] font-semibold text-white">
            {symbol}
            {verified ? (
              <span className="inline-flex scale-[0.72]">
                <VerifiedMark />
              </span>
            ) : null}
          </span>
          <span className="block truncate font-sans text-[7.6px] text-[#a9a9a9]">{name}</span>
        </span>
        <span className="min-w-0 border-l border-[#2a2b30] pl-[5px]">{bar('w-[70%]')}</span>
        <span className="min-w-0">{bar('w-[60%]')}</span>
        <Sparkline points={[]} tone="flat" />
        <span className="grid min-w-0 gap-[4px]">
          {bar('w-[80%]')}
          {bar('w-[50%]')}
        </span>
      </span>
    </article>
  );
}

function TokenLogo({ symbol }: { symbol: string }) {
  const src = tokenLogo(symbol);
  if (src) {
    return <img src={src} alt="" width={25} height={25} className="h-[25px] w-[25px] shrink-0 rounded-full object-cover" />;
  }
  if (symbol === 'ETH') {
    return (
      <span className="flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full border border-[#2e2e2e] bg-[#161616] text-[#e6e6e6]">
        <EthDiamondIcon size={14} />
      </span>
    );
  }
  return (
    <span className="flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-sun bg-[#0a0a0a] font-sans text-[13px] font-bold text-sun">
      {symbol.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The columns of a row, Trade aside. The name and the price share what is
 * left, and the price never drops below what "0.001097 ETH" and its change
 * line need, so a 360px screen cuts the token name before it cuts the price.
 */
const ROW_GRID =
  'grid min-w-0 flex-1 grid-cols-[8px_25px_minmax(36px,1fr)_46px_40px_30px_minmax(66px,1fr)] items-center gap-[4px]';

/**
 * One token on one line: who it is, two pool figures, the last 24 hours as a
 * line, the price with its 24-hour change and trade count, and Trade, which
 * opens the swap with this token selected.
 */
function TokenRow({ rank, row }: { rank: number; row: Row }) {
  const { t } = useLocale();
  const traded = row.trades != null && row.trades > 0;
  const up = traded && row.change != null && row.change >= 0;
  const down = traded && row.change != null && row.change < 0;
  const head = (
    <>
      <span className="text-center font-sans text-[9.5px] font-semibold text-white">{rank}</span>
      <TokenLogo symbol={row.symbol} />
      <span className="min-w-0">
        <span className="flex items-center gap-[3px] font-sans text-[9.6px] font-semibold text-white">
          {row.symbol}
          {row.verified ? (
            <span className="inline-flex scale-[0.72]">
              <VerifiedMark />
            </span>
          ) : null}
        </span>
        <span className="block truncate font-sans text-[7.6px] text-[#a9a9a9]">{row.name}</span>
      </span>
      {row.stats.map((s, i) => (
        <span key={s.label} className={`min-w-0 ${i ? '' : 'border-l border-[#2a2b30] pl-[5px]'}`}>
          <span className="block truncate font-sans text-[8.6px] font-semibold text-white">
            <FigureText figure={s} />
          </span>
          <span className="block truncate font-sans text-[7px] text-[#a9a9a9]">{t(s.label)}</span>
        </span>
      ))}
      <Sparkline points={row.spark} tone={up ? 'up' : down ? 'down' : 'flat'} />
      <span className="min-w-0">
        <span className="block truncate font-sans text-[8.6px] font-semibold text-white">
          <FigureText figure={row.price} />
        </span>
        <span className="block truncate font-sans text-[7.5px] text-[#a9a9a9]">
          {row.trades == null ? (
            '-'
          ) : !traded ? (
            t('tokens.noTrades24h')
          ) : (
            <>
              {row.change != null ? (
                <span className={up ? 'text-[#2fd27a]' : 'text-[#f05252]'}>
                  {`${up ? UP : DOWN} ${Math.abs(row.change).toFixed(1)}%`}{' '}
                </span>
              ) : null}
              {row.trades === 1 ? t('tokens.tradeOne') : t('tokens.tradeMany', { n: String(row.trades) })}
            </>
          )}
        </span>
      </span>
    </>
  );
  return (
    <article className="flex h-[38.5px] min-w-0 items-center gap-[6px] rounded-[6px] border border-[#23242a] bg-[#0d0d0e] pl-[7px] pr-[5px]">
      {row.href ? (
        <Link href={row.href} className={`${ROW_GRID} no-underline`}>
          {head}
        </Link>
      ) : (
        <span className={ROW_GRID}>{head}</span>
      )}
      <Link
        href={row.trade}
        aria-label={t('tokens.tradeAria', { symbol: row.symbol })}
        className="btn-sun hit-y-44 h-[22px] w-[40px] shrink-0 rounded-[4px] font-sans text-[9px] font-semibold no-underline"
      >
        {t('tokens.trade')}
      </Link>
    </article>
  );
}

/** The unit is written out: an 8px diamond read as a currency sign, not as ETH. */
function FigureText({ figure }: { figure: Figure }) {
  return <>{figure.unit ? `${figure.value} ${figure.unit}` : figure.value}</>;
}

/**
 * The last 24 hours as a step line: the price holds between trades and steps
 * on each one. A price that did not move draws flat across the middle, and a
 * row with no price at all still gets that flat line, never an empty chart.
 */
function Sparkline({ points, tone }: { points: number[]; tone: 'up' | 'down' | 'flat' }) {
  const w = 30;
  const h = 18;
  const color = tone === 'up' ? '#2fd27a' : tone === 'down' ? '#f05252' : '#8a8a8f';
  const min = points.length ? Math.min(...points) : 0;
  const max = points.length ? Math.max(...points) : 0;
  const flat = points.length < 2 || !(max > min);
  const y = (p: number) => (flat ? h / 2 : h - 2 - ((p - min) / (max - min)) * (h - 4));
  const x = (i: number) => (points.length < 2 ? (i ? w : 0) : (i / (points.length - 1)) * w);
  const line = flat
    ? `M0 ${h / 2} H${w}`
    : points.map((p, i) => (i ? `H${x(i).toFixed(1)} V${y(p).toFixed(1)}` : `M0 ${y(p).toFixed(1)}`)).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0" aria-hidden>
      {flat ? null : <path d={`${line} V${h} H0 Z`} fill={color} fillOpacity="0.12" />}
      <path d={line} fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

function GiwaCard(): ReactNode {
  const { t } = useLocale();
  const [backedBefore, backedAfter] = t('tokens.backedBy').split('{upbit}');
  return (
    <section className="mt-[4px] rounded-[6px] border border-[#23242a] bg-[#0d0d0e] px-[22px] py-[14px]">
      <div className="flex items-center gap-[12px]">
        <span className="flex items-center gap-[8px] font-sans text-[14px] font-bold tracking-[0.04em] text-white">
          <GiwaMarkIcon size={20} />
          GIWA
        </span>
        <span className="h-[16px] w-px bg-[#3a3b40]" aria-hidden />
        <span className="font-sans text-[10px] text-[#cfcfcf]">
          {backedBefore}
          <span className="font-semibold text-white">Upbit</span>
          {backedAfter}
        </span>
      </div>
      <p className="m-0 mt-[8px] font-sans text-[10px] leading-[14px] text-[#cfcfcf]">
        {t('tokens.giwaAbout')}
      </p>
      <a
        href="https://giwa.io"
        target="_blank"
        rel="noreferrer noopener"
        className="mt-[6px] inline-flex items-center gap-[8px] font-sans text-[10px] text-sun no-underline"
      >
        {t('tokens.learnGiwa')}
        <ArrowRightIcon size={11} strokeWidth={1.8} />
      </a>
    </section>
  );
}

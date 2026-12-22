'use client';

import { useEffect, useRef, useState } from 'react';
import type { CandlestickData, IChartApi, IPriceLine, ISeriesApi, Time, UTCTimestamp } from 'lightweight-charts';
import type { Candle } from '../lib/tokenMarket';
import { useLocale } from './LocaleProvider';

/**
 * The chart on a token page, drawn with TradingView Lightweight Charts.
 *
 * The candles arrive complete from the server: one per bucket across the
 * window, a quiet bucket holding the previous close, built from the pool's own
 * price (or market cap, or ETH liquidity) after every change of its reserves.
 * The dashed gold line is the value now, which the last candle ends on.
 *
 * The TradingView mark at the bottom left is the library's own attribution,
 * which its licence asks for. It is a link; the library adds this site's
 * address to it as a referral tag, which leaves the page only if it is clicked.
 */

const UP = '#2fd27a';
const DOWN = '#f05252';
/** Volume bars are grey, under the candles, as the design draws them. */
const VOLUME_BAR = '#3a3a3a';
/** Past this many candles the chart opens on the newest and pans back for more. */
const OPEN_BARS = 300;
const OPEN_VIEW = 240;
const GRID = '#1f1f1f';
/**
 * Axis text. Light enough that the library also picks the light TradingView
 * mark for a dark chart (it switches above a brightness of 160).
 */
const AXIS_TEXT = '#b0b0b0';
/** The site's gold (tailwind sun): the line and tag marking the value now. */
const SUN = '#f7d047';
const SUN_INK = '#1a1405';
/** Share of the height the volume bars may use, at the bottom. */
const VOLUME_SHARE = 0.18;
const FONT = 'var(--font-geist-mono), ui-monospace, monospace';

/** Five significant figures, trailing zeros dropped: 0.012605, 1260.5, 42.51. */
export function chartValue(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (v === 0) return '0';
  return Number(v.toPrecision(5)).toString();
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The reader's local time; the library works in UTC seconds. */
function localTime(time: Time): string {
  const d = new Date(Number(time) * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localDay(time: Time, locale: string): string {
  return new Date(Number(time) * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

type Hover = { open: number; high: number; low: number; close: number } | null;

export function TokenChart({
  candles,
  currentValue,
  height = 300,
  label,
}: {
  candles: Candle[];
  /** The value now; marked with the dashed line. */
  currentValue: number | null;
  height?: number;
  /** What the chart shows, for screen readers. Defaults to the price chart. */
  label?: string;
}) {
  const { t, locale } = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const bars = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const nowLine = useRef<IPriceLine | null>(null);
  /** Day candles label their ticks with dates; every other size with times, as the design does. */
  const daily = useRef(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<Hover>(null);

  // One chart per mount. The library is loaded here, in the browser only, and
  // never in the first page bundle.
  useEffect(() => {
    let disposed = false;
    let made: IChartApi | null = null;
    import('lightweight-charts')
      .then((lw) => {
        const el = box.current;
        if (disposed || !el) return;
        made = lw.createChart(el, {
          autoSize: true,
          layout: {
            background: { type: lw.ColorType.Solid, color: 'transparent' },
            textColor: AXIS_TEXT,
            fontFamily: FONT,
            fontSize: 12,
            attributionLogo: true,
          },
          grid: {
            vertLines: { color: GRID, style: lw.LineStyle.Dashed },
            horzLines: { color: GRID, style: lw.LineStyle.Dashed },
          },
          crosshair: { mode: lw.CrosshairMode.Normal },
          rightPriceScale: { borderColor: GRID, scaleMargins: { top: 0.08, bottom: VOLUME_SHARE + 0.04 } },
          timeScale: {
            borderColor: GRID,
            timeVisible: true,
            secondsVisible: false,
            fixLeftEdge: true,
            fixRightEdge: true,
            tickMarkFormatter: (time: Time) => (daily.current ? localDay(time, locale) : localTime(time)),
          },
          localization: {
            locale,
            priceFormatter: chartValue,
            timeFormatter: (time: Time) => `${localDay(time, locale)} ${localTime(time)}`,
          },
        });
        bars.current = made.addSeries(lw.CandlestickSeries, {
          upColor: UP,
          downColor: DOWN,
          borderUpColor: UP,
          borderDownColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          // The gold line below marks now; the library's own last-value line would repeat it.
          priceLineVisible: false,
          lastValueVisible: false,
          // Prices here are far below the default step of 0.01.
          priceFormat: { type: 'custom', formatter: chartValue, minMove: 1e-12 },
        });
        volume.current = made.addSeries(lw.HistogramSeries, {
          priceScaleId: 'volume',
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: { type: 'custom', formatter: chartValue, minMove: 1e-12 },
        });
        made.priceScale('volume').applyOptions({ scaleMargins: { top: 1 - VOLUME_SHARE, bottom: 0 }, visible: false });
        made.subscribeCrosshairMove((param) => {
          const bar = bars.current ? (param.seriesData.get(bars.current) as CandlestickData | undefined) : undefined;
          setHover(bar && 'open' in bar ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close } : null);
        });
        chart.current = made;
        setReady(true);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      made?.remove();
      chart.current = null;
      bars.current = null;
      volume.current = null;
      nowLine.current = null;
    };
  }, [locale]);

  useEffect(() => {
    if (!ready || !bars.current || !volume.current || !chart.current) return;
    daily.current = candles.length > 1 && candles[1].time - candles[0].time >= 86400;
    bars.current.setData(
      candles.map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close }))
    );
    const anyVolume = candles.some((c) => c.volumeEth > 0);
    volume.current.setData(
      anyVolume
        ? candles.map((c) => ({ time: c.time as UTCTimestamp, value: c.volumeEth, color: VOLUME_BAR }))
        : []
    );
    if (nowLine.current) {
      bars.current.removePriceLine(nowLine.current);
      nowLine.current = null;
    }
    if (currentValue != null && Number.isFinite(currentValue)) {
      nowLine.current = bars.current.createPriceLine({
        price: currentValue,
        color: SUN,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        axisLabelColor: SUN,
        axisLabelTextColor: SUN_INK,
      });
    }
    if (candles.length > OPEN_BARS) {
      chart.current.timeScale().setVisibleLogicalRange({ from: candles.length - OPEN_VIEW, to: candles.length - 1 });
    } else {
      chart.current.timeScale().fitContent();
    }
  }, [ready, candles, currentValue]);

  const unreadable = failed || (!candles.length && currentValue == null);

  return (
    <div className="relative w-full">
      <div ref={box} role="img" aria-label={label ?? t('token.priceChart')} style={{ height }} className={unreadable ? 'hidden' : 'w-full'} />
      {unreadable ? (
        <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>
          {t('chart.unreadable')}
        </div>
      ) : null}
      {!unreadable && hover ? (
        <p className="pointer-events-none absolute left-2 top-1 z-10 m-0 flex gap-2.5 font-mono text-[11px] text-[#a9a9a9]">
          {(
            [
              ['O', hover.open],
              ['H', hover.high],
              ['L', hover.low],
              ['C', hover.close],
            ] as const
          ).map(([k, v]) => (
            <span key={k}>
              {k} <span className={hover.close >= hover.open ? 'text-[#2fd27a]' : 'text-[#f05252]'}>{chartValue(v)}</span>
            </span>
          ))}
        </p>
      ) : null}
      {!unreadable && !candles.length ? (
        <p className="pointer-events-none absolute left-3 top-2 m-0 text-xs text-muted">{t('chart.noTrades')}</p>
      ) : null}
    </div>
  );
}

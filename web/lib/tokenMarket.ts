/**
 * Trade prints, pool prices and candles for a token's ETH pool.
 *
 * A print is one swap: ETH paid or received, divided by tokens moved. It gives
 * the trade's volume, side and size. The price the chart, the 24-hour change,
 * high and low use is the pool's own price after every change of its reserves
 * (each Sync), the same price the page shows as "now", so the last candle
 * always ends on it. A trade's average price differs from that by the trade's
 * price impact, which on a thin pool is large.
 */

import { ethers } from 'ethers';

export type Print = {
  time: number;
  priceEth: number;
  volumeEth: number;
  /** buy when FLZ left the pool. Absent on prints built before sides were read. */
  side?: 'buy' | 'sell';
  flzAmount?: number;
};

export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeEth: number;
};

/**
 * The ranges the token API accepts: the span the trade and volume figures
 * cover, and the chart window when no candle size is asked for. All three are
 * cut from one 24-hour read of the pool. Longer ranges would need trades stored by Flizy: GIWA answers at most
 * about 10,000 blocks (under three hours) per log request.
 */
export type ChartRange = '1h' | '4h' | '1d';

export const CHART_RANGES: ChartRange[] = ['1h', '4h', '1d'];

export function isChartRange(value: string): value is ChartRange {
  return (CHART_RANGES as string[]).includes(value);
}

export function printFromSwap(args: {
  flzIsToken0: boolean;
  amount0In: bigint;
  amount1In: bigint;
  amount0Out: bigint;
  amount1Out: bigint;
  time: number;
  /** The token's decimals; ETH is always 18. FLZ is 18, other tokens may not be. */
  tokenDecimals?: number;
}): Print | null {
  const flzIn = args.flzIsToken0 ? args.amount0In : args.amount1In;
  const flzOut = args.flzIsToken0 ? args.amount0Out : args.amount1Out;
  const ethIn = args.flzIsToken0 ? args.amount1In : args.amount0In;
  const ethOut = args.flzIsToken0 ? args.amount1Out : args.amount0Out;
  const flz = flzIn > 0n ? flzIn : flzOut;
  const eth = ethIn > 0n ? ethIn : ethOut;
  if (flz <= 0n || eth <= 0n) return null;
  if (!Number.isFinite(args.time)) return null;
  const decimals = args.tokenDecimals ?? 18;
  const tokenAmount = Number(ethers.formatUnits(flz, decimals));
  const priceEth = Number(ethers.formatEther(eth)) / tokenAmount;
  const volumeEth = Number(ethers.formatEther(eth));
  if (!Number.isFinite(priceEth) || priceEth <= 0) return null;
  if (!Number.isFinite(volumeEth) || volumeEth < 0) return null;
  // FLZ leaving the pool is somebody buying it.
  const side = flzOut > 0n && flzIn === 0n ? 'buy' : 'sell';
  return { time: args.time, priceEth, volumeEth, side, flzAmount: tokenAmount };
}

/** Percent move from the first print to the last. One print is not a move. */
export function changePct(prints: Print[]): number | null {
  const sorted = prints
    .filter((print) => Number.isFinite(print.priceEth) && print.priceEth > 0 && Number.isFinite(print.time))
    .slice()
    .sort((a, b) => a.time - b.time);
  if (sorted.length < 2) return null;
  const open = sorted[0].priceEth;
  const close = sorted[sorted.length - 1].priceEth;
  if (!(open > 0) || !Number.isFinite(close)) return null;
  return ((close - open) / open) * 100;
}

/** Seconds per candle: about 30 to 50 points whatever the range. */
export function bucketForRange(range: ChartRange): number {
  if (range === '1h') return 120;
  if (range === '4h') return 600;
  return 1800;
}

/** Seconds of history the range displays. */
export function rangeSeconds(range: ChartRange): number {
  if (range === '1h') return 60 * 60;
  if (range === '4h') return 4 * 60 * 60;
  return 24 * 60 * 60;
}

/**
 * Candle sizes the chart offers. Every size is drawn over the whole 24 hours
 * Flizy reads (1m is 1,441 candles; the chart opens on the newest and pans
 * back). A 1d candle is a UTC day, so the window shows today and the part of
 * yesterday it covers; there is no older history to draw more.
 */
export type ChartInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
export const CHART_INTERVALS: ChartInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

export function isChartInterval(value: string): value is ChartInterval {
  return (CHART_INTERVALS as string[]).includes(value);
}

/** Seconds per candle, and seconds of the day it is drawn over. */
export function intervalSpec(interval: ChartInterval): { bucketSec: number; windowSec: number } {
  const DAY = 24 * 60 * 60;
  switch (interval) {
    case '1m':
      return { bucketSec: 60, windowSec: DAY };
    case '5m':
      return { bucketSec: 300, windowSec: DAY };
    case '15m':
      return { bucketSec: 900, windowSec: DAY };
    case '1h':
      return { bucketSec: 3600, windowSec: DAY };
    case '4h':
      return { bucketSec: 4 * 3600, windowSec: DAY };
    default:
      return { bucketSec: DAY, windowSec: DAY };
  }
}

/** A level read from the pool at a moment: its price or its ETH reserve after a Sync. */
export type LevelPoint = { time: number; value: number };

/**
 * Candles for a level that only changes at events (the pool's price or its
 * ETH liquidity after each Sync). Each candle opens at the level the previous one closed
 * at, or at `startValue` (the level before the window) for the first; a
 * bucket with no event is left out, as price candles leave out buckets with no
 * trade. Volume is not a property of a level, so it is zero.
 */
export function buildLevelCandles(points: LevelPoint[], bucketSec: number, startValue: number | null): Candle[] {
  if (!Number.isInteger(bucketSec) || bucketSec < 1) throw new Error('bucket');
  const sorted = points
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value) && p.value >= 0)
    .slice()
    .sort((a, b) => a.time - b.time);
  const out: Candle[] = [];
  let last = startValue != null && Number.isFinite(startValue) ? startValue : null;
  for (const p of sorted) {
    const time = Math.floor(p.time / bucketSec) * bucketSec;
    const current = out[out.length - 1];
    if (!current || current.time !== time) {
      const open = last ?? p.value;
      out.push({ time, open, high: Math.max(open, p.value), low: Math.min(open, p.value), close: p.value, volumeEth: 0 });
    } else {
      current.high = Math.max(current.high, p.value);
      current.low = Math.min(current.low, p.value);
      current.close = p.value;
    }
    last = p.value;
  }
  return out;
}

/** The same candles multiplied by a constant: price candles times supply give market cap. */
export function scaleCandles(candles: Candle[], factor: number): Candle[] {
  if (!Number.isFinite(factor) || factor <= 0) return [];
  return candles.map((c) => ({ ...c, open: c.open * factor, high: c.high * factor, low: c.low * factor, close: c.close * factor }));
}

/**
 * One candle per bucket from the window's first bucket to its last. A bucket
 * with no event holds the previous close (a pool's price does not move
 * without a trade), so the chart's time axis is real time and quiet stretches
 * read as flat. Before the first known level nothing is drawn.
 */
export function fillCandles(candles: Candle[], bucketSec: number, windowStart: number, windowEnd: number, startValue: number | null): Candle[] {
  if (!Number.isInteger(bucketSec) || bucketSec < 1) throw new Error('bucket');
  const first = Math.floor(windowStart / bucketSec) * bucketSec;
  const last = Math.floor(windowEnd / bucketSec) * bucketSec;
  // A guard, not a limit the page reaches: the widest window (1m over a day) is 1,441 buckets.
  if ((last - first) / bucketSec > 2000) throw new Error('too many buckets');
  const byTime = new Map(candles.map((c) => [c.time, c]));
  const out: Candle[] = [];
  let close = startValue != null && Number.isFinite(startValue) ? startValue : null;
  for (let t = first; t <= last; t += bucketSec) {
    const real = byTime.get(t);
    if (real) {
      out.push(real);
      close = real.close;
    } else if (close != null) {
      out.push({ time: t, open: close, high: close, low: close, close, volumeEth: 0 });
    }
  }
  return out;
}

/** Adds each swap's ETH to the candle of its bucket. */
export function addVolume(candles: Candle[], prints: Print[], bucketSec: number): Candle[] {
  const out = candles.map((c) => ({ ...c, volumeEth: 0 }));
  const byTime = new Map(out.map((c) => [c.time, c]));
  for (const p of prints) {
    if (!Number.isFinite(p.time) || !Number.isFinite(p.volumeEth) || p.volumeEth <= 0) continue;
    const c = byTime.get(Math.floor(p.time / bucketSec) * bucketSec);
    if (c) c.volumeEth += p.volumeEth;
  }
  return out;
}

/** The pool's reserves, token0 then token1, as a pair holds them. */
export type Reserves = { r0: bigint; r1: bigint };

/** What a pair event did to the reserves; the Sync just before it gives the reserves after. */
export type ReserveChange =
  | { kind: 'swap'; amount0In: bigint; amount1In: bigint; amount0Out: bigint; amount1Out: bigint }
  | { kind: 'mint'; amount0: bigint; amount1: bigint }
  | { kind: 'burn'; amount0: bigint; amount1: bigint };

/**
 * The reserves before an event, from the reserves after it (its Sync) and the
 * amounts it moved. A swap left the pool holding in minus out more; a mint
 * added its amounts and a burn took its amounts away. This is how the price
 * when the day opened is known exactly without reading old chain state. Null
 * when the result would be negative (the pair is not a standard V2 pair).
 */
export function reservesBefore(after: Reserves, change: ReserveChange): Reserves | null {
  let r0: bigint;
  let r1: bigint;
  if (change.kind === 'swap') {
    r0 = after.r0 - change.amount0In + change.amount0Out;
    r1 = after.r1 - change.amount1In + change.amount1Out;
  } else if (change.kind === 'mint') {
    r0 = after.r0 - change.amount0;
    r1 = after.r1 - change.amount1;
  } else {
    r0 = after.r0 + change.amount0;
    r1 = after.r1 + change.amount1;
  }
  return r0 < 0n || r1 < 0n ? null : { r0, r1 };
}

/**
 * ETH per whole token, and the ETH side, from a pair's reserves. Null for an
 * empty side, which has no price.
 */
export function poolLevels(reserves: Reserves, tokenIs0: boolean, tokenDecimals: number): { priceEth: number | null; liquidityEth: number } {
  const token = tokenIs0 ? reserves.r0 : reserves.r1;
  const eth = tokenIs0 ? reserves.r1 : reserves.r0;
  const liquidityEth = Number(ethers.formatEther(eth));
  if (token <= 0n || eth <= 0n) return { priceEth: null, liquidityEth };
  const priceEth = Number(ethers.formatEther((eth * 10n ** BigInt(tokenDecimals)) / token));
  return { priceEth: Number.isFinite(priceEth) && priceEth > 0 ? priceEth : null, liquidityEth };
}

export function sumVolume(prints: Print[]): number {
  return prints.reduce((total, print) => {
    if (!Number.isFinite(print.volumeEth) || print.volumeEth <= 0) return total;
    return total + print.volumeEth;
  }, 0);
}

/**
 * Inclusive block ranges of at most `size` blocks covering [from, to], in
 * order, with no gap and no overlap. GIWA refuses a log request much over
 * 10,000 blocks, so a day is read as several.
 */
export function blockChunks(from: number, to: number, size: number): Array<[number, number]> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(size) || size < 1) {
    throw new Error('chunks');
  }
  const out: Array<[number, number]> = [];
  for (let start = Math.max(0, from); start <= to; start += size) {
    out.push([start, Math.min(to, start + size - 1)]);
  }
  return out;
}

export type DayStats = {
  high: number | null;
  low: number | null;
  volumeEth: number;
  trades: number;
  buys: number;
  sells: number;
  changePct: number | null;
};

/**
 * The 24-hour figures. The change runs from the pool price when the day opened
 * to the price now; high and low cover the opening, every price the pool held
 * during the day and the price now. With no reserve change in the day there is
 * no change to state (null), and high and low are the one price it held.
 * Volume, trades and sides come from the swaps.
 */
export function spotDayStats(args: { open: number | null; points: LevelPoint[]; current: number | null; prints: Print[] }): DayStats {
  const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v > 0;
  const levels = [args.open, ...args.points.map((p) => p.value), args.current].filter(ok);
  const valid = args.prints.filter((p) => Number.isFinite(p.priceEth) && p.priceEth > 0);
  const moved = args.points.length > 0 && ok(args.open) && ok(args.current);
  return {
    high: levels.length ? Math.max(...levels) : null,
    low: levels.length ? Math.min(...levels) : null,
    volumeEth: sumVolume(valid),
    trades: valid.length,
    buys: valid.filter((p) => p.side === 'buy').length,
    sells: valid.filter((p) => p.side === 'sell').length,
    changePct: moved ? (((args.current as number) - (args.open as number)) / (args.open as number)) * 100 : null,
  };
}

/**
 * Who traded, from the FLZ transfers in the swap's transaction.
 *
 * Not tx.from: a Flizy wallet's trade is submitted by the ops key, so the
 * sender would name Flizy, not the trader. The trader is the end of the FLZ
 * movement that is not pool or router plumbing: where FLZ went on a buy,
 * where it came from on a sell.
 */
export function traderFromTransfers(
  transfers: Array<{ from: string; to: string }>,
  side: 'buy' | 'sell',
  plumbing: string[]
): string | null {
  const infra = new Set(plumbing.map((a) => a.toLowerCase()));
  for (const t of transfers) {
    const end = side === 'buy' ? t.to : t.from;
    if (end && !infra.has(end.toLowerCase()) && end !== ethers.ZeroAddress) return ethers.getAddress(end);
  }
  return null;
}

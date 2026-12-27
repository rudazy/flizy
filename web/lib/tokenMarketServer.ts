/**
 * Spot price and swap prints for a token against ETH.
 *
 * FLZ reads the Flizy pool. Any other token reads the pool the swap router's
 * own factory holds for it and WETH, which is the pool a trade on Flizy goes
 * through, and only for a token the account has imported (the route checks).
 * Field names say "flz" because FLZ came first; for another token they mean
 * that token. Dollar marks are not computed here.
 *
 * One read covers the last 24 hours, and every range the page offers is cut
 * from it: the chart, the 24-hour figures and the recent trades all describe
 * the same trades. GIWA answers at most about 10,000 blocks per log request
 * (1-second blocks), so the day is read in chunks.
 */

import { ethers } from 'ethers';
import { getDexAddresses, getWebChain } from './dexServer';
import {
  addVolume,
  blockChunks,
  buildLevelCandles,
  bucketForRange,
  changePct,
  fillCandles,
  intervalSpec,
  poolLevels,
  printFromSwap,
  rangeSeconds,
  reservesBefore,
  scaleCandles,
  spotDayStats,
  traderFromTransfers,
  type Candle,
  type ChartInterval,
  type ChartRange,
  type DayStats,
  type LevelPoint,
  type Print,
  type ReserveChange,
  type Reserves,
} from './tokenMarket';

const SWAP_ABI = [
  'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)',
  // The pool's reserves after every change (trades, adds, removes): its price and liquidity.
  'event Sync(uint112 reserve0, uint112 reserve1)',
  // Read only for the day's first change, to know the reserves before it.
  'event Mint(address indexed sender, uint amount0, uint amount1)',
  'event Burn(address indexed sender, uint amount0, uint amount1, address indexed to)',
  'function token0() view returns (address)',
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
];

const ERC20_ABI = [
  'function totalSupply() view returns (uint256)',
  'function name() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
];

const iface = new ethers.Interface(SWAP_ABI);
const erc20 = new ethers.Interface(ERC20_ABI);

/** Under GIWA's refusal point (about 10,000 blocks), with room to spare. */
const LOG_CHUNK = 9_000;
/**
 * Log requests in flight at once: every chunk of the day (about ten). ethers
 * sends requests made together as one JSON-RPC batch, so the day's logs cost
 * one round trip instead of four; a chunk the node refuses is still retried
 * on its own.
 */
const CHUNK_PARALLEL = 12;
const DAY_SECONDS = 24 * 60 * 60;
/** Trades in the Recent activity table; each costs one receipt read. */
const ACTIVITY_ROWS = 20;

export type ActivityRow = {
  time: number;
  side: 'buy' | 'sell';
  ethAmount: number;
  flzAmount: number;
  /** The trading wallet, or null when the receipt does not show one. */
  trader: string | null;
  txHash: string;
  txUrl: string;
};

export type TokenSnapshot = {
  symbol: string;
  name: string;
  address: string;
  pair: string;
  chainName: string;
  explorerBaseUrl: string;
  priceEth: string | null;
  flzPerEth: string | null;
  reserveEth: string | null;
  reserveFlz: string | null;
  marketCapEth: string | null;
  liquidityEth: string | null;
  change1hPct: number | null;
  /** Figures for the selected range. */
  volumeEth: string | null;
  trades: number | null;
  range: ChartRange;
  /** The candle size the chart shows, when the page asked for one (?interval=). */
  interval: ChartInterval | null;
  candles: Candle[];
  /** The same window as candles: market cap (price times the fixed supply) and the pool's ETH liquidity. */
  marketCapCandles: Candle[];
  liquidityCandles: Candle[];
  /**
   * The chart's window, and the pool price it opened at: the last price before
   * the window, or the day's opening price when the window starts with the day.
   */
  windowStart: number;
  windowEnd: number;
  startPriceEth: number | null;
  /** The last 24 hours, whatever range the chart shows. */
  day: DayStats | null;
  activity: ActivityRow[];
  chartError: boolean;
};

/** Everything one read of the pool learned, before a range is chosen. */
export type TokenDay = {
  pool: Omit<
    TokenSnapshot,
    | 'change1hPct'
    | 'volumeEth'
    | 'trades'
    | 'range'
    | 'interval'
    | 'candles'
    | 'marketCapCandles'
    | 'liquidityCandles'
    | 'windowStart'
    | 'windowEnd'
    | 'startPriceEth'
    | 'day'
    | 'activity'
    | 'chartError'
  >;
  prints: Print[];
  /** The pool price (ETH per whole token) after each Sync in the day, oldest first. */
  spot: LevelPoint[];
  /** The pool's ETH reserve after each Sync in the day, oldest first. */
  liquidity: LevelPoint[];
  /**
   * Price and liquidity when the day opened: the reserves before its first
   * change, or the pool now when nothing changed. Null when they cannot be
   * known (the first change was not a standard swap, add or remove).
   */
  openPriceEth: number | null;
  openLiquidityEth: number | null;
  activity: ActivityRow[];
  now: number;
  chartError: boolean;
  /**
   * Some log chunks were refused, so the prints are incomplete: the chart is
   * still drawn from them, but trade counts and volume are not stated.
   */
  partial: boolean;
};

/** Kept for the FLZ callers; the shape is the same for every token. */
export type FlzDay = TokenDay;

/** Which token, which pool, and how many decimals its amounts carry. */
export type TokenPool = { token: string; pair: string; symbol: string; decimals: number };

const FACTORY_ABI = ['function getPair(address, address) view returns (address)'];
const ROUTER_ABI = ['function factory() view returns (address)'];

/**
 * The token's ETH pool as the swap router sees it, or null when there is none.
 * The router names its own factory, so this is the pool a Flizy trade uses.
 */
export async function findEthPair(token: string): Promise<string | null> {
  const chain = getWebChain();
  const dex = getDexAddresses();
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId, { staticNetwork: true });
  const factory = String(await new ethers.Contract(dex.dexRouter, ROUTER_ABI, provider).factory());
  const pair = String(await new ethers.Contract(factory, FACTORY_ABI, provider).getPair(token, dex.wrappedNative));
  return ethers.isAddress(pair) && pair !== ethers.ZeroAddress ? ethers.getAddress(pair) : null;
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return out;
}

/**
 * Swap, Sync, Mint and Burn logs over [from, to], in one request per chunk
 * (the topics are an OR), read in chunks GIWA accepts. A chunk refused twice is left out and
 * the others are kept, so one bad chunk cannot blank the chart; only when
 * every chunk fails does the read fail.
 */
async function swapLogs(provider: ethers.JsonRpcProvider, pair: string, from: number, to: number) {
  const topic = ['Swap', 'Sync', 'Mint', 'Burn'].map((name) => iface.getEvent(name)!.topicHash);
  const chunks = blockChunks(from, to, LOG_CHUNK);
  const parts = await inBatches(chunks, CHUNK_PARALLEL, async ([a, b]) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await provider.getLogs({ address: pair, topics: [topic], fromBlock: a, toBlock: b });
      } catch {
        // Retried once below; a second refusal leaves this chunk out.
      }
    }
    return null;
  });
  if (chunks.length && parts.every((p) => p === null)) throw new Error('every log chunk failed');
  return { logs: parts.flatMap((p) => p ?? []), missed: parts.filter((p) => p === null).length };
}

/** A pair log as eth_getLogs returns it: enough to order, pair and parse it. */
export type PoolLog = { blockNumber: number; index: number; transactionHash: string; topics: readonly string[]; data: string };

/**
 * A day of one pair's logs, read in chain order: the pool price and ETH
 * liquidity after every Sync, the swaps as prints, and the price and
 * liquidity when the day opened.
 *
 * The opening is exact: a V2 pair emits Sync and then, in the same
 * transaction, the Swap, Mint or Burn that caused it, so the reserves before
 * the day's first change are its Sync minus what that event moved. With no
 * change in the day the pool held today's reserves all day. When the first
 * Sync has no such partner (a bare sync() call) the opening is not known and
 * is null rather than guessed.
 */
export function poolDayFromLogs<L extends PoolLog>(
  logs: L[],
  opts: { tokenIs0: boolean; decimals: number; timeOf: (blockNumber: number) => number; currentPriceEth: number | null; currentLiquidityEth: number | null }
): {
  spot: LevelPoint[];
  liquidity: LevelPoint[];
  withPrints: Array<{ log: L; print: Print }>;
  openPriceEth: number | null;
  openLiquidityEth: number | null;
} {
  const ordered = logs.slice().sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
  const parsedLogs = ordered.map((log) => {
    try {
      return { log, parsed: iface.parseLog({ topics: [...log.topics], data: log.data }) };
    } catch {
      return { log, parsed: null };
    }
  });
  const spot: LevelPoint[] = [];
  const liquidity: LevelPoint[] = [];
  const withPrints: Array<{ log: L; print: Print }> = [];
  let firstChange: { after: Reserves; change: ReserveChange | null } | null = null;
  for (let i = 0; i < parsedLogs.length; i += 1) {
    const { log, parsed } = parsedLogs[i];
    if (parsed && parsed.name === 'Sync') {
      const after = { r0: parsed.args.reserve0 as bigint, r1: parsed.args.reserve1 as bigint };
      const levels = poolLevels(after, opts.tokenIs0, opts.decimals);
      const time = opts.timeOf(log.blockNumber);
      if (levels.priceEth != null) spot.push({ time, value: levels.priceEth });
      if (Number.isFinite(levels.liquidityEth)) liquidity.push({ time, value: levels.liquidityEth });
      if (!firstChange) {
        const next = parsedLogs[i + 1];
        const paired = next && next.log.transactionHash === log.transactionHash && next.log.index === log.index + 1 ? next.parsed : null;
        let change: ReserveChange | null = null;
        if (paired?.name === 'Swap') {
          change = {
            kind: 'swap',
            amount0In: paired.args.amount0In as bigint,
            amount1In: paired.args.amount1In as bigint,
            amount0Out: paired.args.amount0Out as bigint,
            amount1Out: paired.args.amount1Out as bigint,
          };
        } else if (paired?.name === 'Mint' || paired?.name === 'Burn') {
          change = { kind: paired.name === 'Mint' ? 'mint' : 'burn', amount0: paired.args.amount0 as bigint, amount1: paired.args.amount1 as bigint };
        }
        firstChange = { after, change };
      }
      continue;
    }
    if (!parsed || parsed.name !== 'Swap') continue;
    const print = printFromSwap({
      flzIsToken0: opts.tokenIs0,
      amount0In: parsed.args.amount0In as bigint,
      amount1In: parsed.args.amount1In as bigint,
      amount0Out: parsed.args.amount0Out as bigint,
      amount1Out: parsed.args.amount1Out as bigint,
      time: opts.timeOf(log.blockNumber),
      tokenDecimals: opts.decimals,
    });
    if (print) withPrints.push({ log, print });
  }

  let openPriceEth: number | null = null;
  let openLiquidityEth: number | null = null;
  if (!firstChange) {
    openPriceEth = opts.currentPriceEth;
    openLiquidityEth = opts.currentLiquidityEth;
  } else {
    const before = firstChange.change ? reservesBefore(firstChange.after, firstChange.change) : null;
    if (before) {
      const levels = poolLevels(before, opts.tokenIs0, opts.decimals);
      openPriceEth = levels.priceEth;
      openLiquidityEth = levels.liquidityEth;
    }
  }
  return { spot, liquidity, withPrints, openPriceEth, openLiquidityEth };
}

export async function loadFlzDay(): Promise<FlzDay> {
  const dex = getDexAddresses();
  return loadTokenDay({ token: dex.flz, pair: dex.pair, symbol: 'FLZ', decimals: 18 });
}

/**
 * One read of a pool's last 24 hours. Independent requests go out together,
 * so a cold read is about three round trips: the pool's reserves with the
 * head block, then the day's logs with the start block, then (for the token
 * page's recent trades only) the receipts. { activity: false } skips the
 * receipts for callers that show no trade list, such as the Explore rows.
 */
export async function loadTokenDay(target: TokenPool, opts: { activity?: boolean } = {}): Promise<TokenDay> {
  const chain = getWebChain();
  const dex = getDexAddresses();
  // The chain is fixed by configuration: without staticNetwork ethers asks
  // the node for its chain id again and again, a round trip each time.
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId, { staticNetwork: true });
  const token = ethers.getAddress(target.token);
  const unit = 10n ** BigInt(target.decimals);
  const day: TokenDay = {
    pool: {
      symbol: target.symbol,
      name: target.symbol,
      address: token,
      pair: target.pair,
      chainName: chain.name,
      explorerBaseUrl: chain.explorerBaseUrl,
      priceEth: null,
      flzPerEth: null,
      reserveEth: null,
      reserveFlz: null,
      marketCapEth: null,
      liquidityEth: null,
    },
    prints: [],
    spot: [],
    liquidity: [],
    openPriceEth: null,
    openLiquidityEth: null,
    activity: [],
    now: Math.floor(Date.now() / 1000),
    chartError: false,
    partial: false,
  };

  const pair = new ethers.Contract(target.pair, SWAP_ABI, provider);
  // Asked for alongside the reserves; its failure is handled where it is used.
  const headRead = provider.getBlock('latest');
  headRead.catch(() => undefined);
  let flzIs0: boolean;
  try {
    const [reserves, token0, supply, tokenName] = await Promise.all([
      pair.getReserves() as Promise<[bigint, bigint, number]>,
      pair.token0() as Promise<string>,
      new ethers.Contract(token, ERC20_ABI, provider).totalSupply() as Promise<bigint>,
      new ethers.Contract(token, ERC20_ABI, provider).name().catch(() => target.symbol) as Promise<string>,
    ]);
    flzIs0 = ethers.getAddress(String(token0)) === token;
    const reserveFlz = flzIs0 ? reserves[0] : reserves[1];
    const reserveEth = flzIs0 ? reserves[1] : reserves[0];
    day.pool.name = tokenName || target.symbol;
    day.pool.reserveFlz = ethers.formatUnits(reserveFlz, target.decimals);
    day.pool.reserveEth = ethers.formatEther(reserveEth);
    if (reserveEth > 0n && reserveFlz > 0n) {
      const one = ethers.parseEther('1');
      // ETH per one whole token, and whole tokens per one ETH.
      day.pool.priceEth = ethers.formatEther((reserveEth * unit) / reserveFlz);
      day.pool.flzPerEth = ethers.formatUnits((reserveFlz * one) / reserveEth, target.decimals);
      day.pool.liquidityEth = ethers.formatEther(reserveEth);
      if (supply > 0n) day.pool.marketCapEth = ethers.formatEther((reserveEth * supply) / reserveFlz);
    }
  } catch {
    return { ...day, chartError: true };
  }

  try {
    const head = await headRead;
    if (!head) throw new Error('no head');
    const headNumber = head.number;
    const fromNumber = Math.max(0, headNumber - DAY_SECONDS);
    // The logs need only the block numbers, so they are read alongside the start block.
    const [start, { logs, missed }] = await Promise.all([provider.getBlock(fromNumber), swapLogs(provider, target.pair, fromNumber, headNumber)]);
    if (!start) throw new Error('no start');
    // Block times are interpolated between two real blocks instead of one
    // getBlock per trade. GIWA closes a block every second, so this is exact
    // to within a block; measuring both ends keeps it right if that changes.
    const secondsPerBlock = headNumber > fromNumber ? (head.timestamp - start.timestamp) / (headNumber - fromNumber) : 1;
    const timeOf = (blockNumber: number) => Math.round(head.timestamp - (headNumber - blockNumber) * secondsPerBlock);
    day.now = head.timestamp;
    day.partial = missed > 0;
    const read = poolDayFromLogs(logs, {
      tokenIs0: flzIs0,
      decimals: target.decimals,
      timeOf,
      currentPriceEth: day.pool.priceEth == null ? null : Number(day.pool.priceEth),
      currentLiquidityEth: day.pool.liquidityEth == null ? null : Number(day.pool.liquidityEth),
    });
    const withPrints = read.withPrints;
    day.prints = withPrints.map((w) => w.print);
    day.spot = read.spot;
    day.liquidity = read.liquidity;
    day.openPriceEth = read.openPriceEth;
    day.openLiquidityEth = read.openLiquidityEth;

    // Who traded, for the newest trades only: one receipt each.
    const plumbing = [target.pair, dex.dexRouter, dex.feeRouter, dex.wrappedNative];
    const transferTopic = erc20.getEvent('Transfer')!.topicHash;
    // The receipts go out together (one batch); a caller that shows no trades skips them.
    const latest = opts.activity === false ? [] : withPrints.slice(-ACTIVITY_ROWS).reverse();
    day.activity = await inBatches(latest, ACTIVITY_ROWS, async ({ log, print }) => {
      let trader: string | null = null;
      try {
        const receipt = await provider.getTransactionReceipt(log.transactionHash);
        const transfers = (receipt?.logs || [])
          .filter((l) => ethers.getAddress(l.address) === token && l.topics[0] === transferTopic)
          .map((l) => {
            const t = erc20.parseLog(l);
            return { from: String(t?.args.from || ''), to: String(t?.args.to || '') };
          });
        trader = traderFromTransfers(transfers, print.side || 'sell', plumbing);
      } catch {
        trader = null;
      }
      return {
        time: print.time,
        side: print.side || 'sell',
        ethAmount: print.volumeEth,
        flzAmount: print.flzAmount || 0,
        trader,
        txHash: log.transactionHash,
        txUrl: `${chain.explorerBaseUrl}/tx/${log.transactionHash}`,
      };
    });
  } catch {
    day.chartError = true;
  }

  return day;
}

/** The page's view of one range, cut from the day. */
export function snapshotFor(day: FlzDay, range: ChartRange, interval: ChartInterval | null = null): TokenSnapshot {
  const since = (seconds: number) => day.prints.filter((p) => p.time >= day.now - seconds);
  const rangePrints = since(rangeSeconds(range));
  // The chart window: the interval's when one was asked for, else the range's.
  const spec = interval ? intervalSpec(interval) : { bucketSec: bucketForRange(range), windowSec: rangeSeconds(range) };
  const windowStart = day.now - spec.windowSec;
  const windowPrints = since(spec.windowSec);
  const spot = day.spot ?? [];
  const liquidity = day.liquidity ?? [];
  const poolPrice = day.pool.priceEth == null ? null : Number(day.pool.priceEth);

  // A window opens at the last level before it, or at the day's opening when
  // it starts with the day.
  const opening = (points: LevelPoint[], dayOpen: number | null) => {
    const before = points.filter((p) => p.time < windowStart);
    return before.length ? before[before.length - 1].value : dayOpen;
  };
  const series = (points: LevelPoint[], start: number | null) =>
    fillCandles(
      buildLevelCandles(points.filter((p) => p.time >= windowStart), spec.bucketSec, start),
      spec.bucketSec,
      windowStart,
      day.now,
      start
    );
  const startPriceEth = opening(spot, day.openPriceEth ?? null);
  const candles = addVolume(series(spot, startPriceEth), windowPrints, spec.bucketSec);
  const volume = rangePrints.reduce((total, p) => total + (Number.isFinite(p.volumeEth) && p.volumeEth > 0 ? p.volumeEth : 0), 0);

  // Market cap is price times the fixed supply; the supply is the ratio of the
  // two figures already read from the pool, so no further read is needed.
  const cap = day.pool.marketCapEth == null ? NaN : Number(day.pool.marketCapEth);
  const supply = poolPrice && poolPrice > 0 && Number.isFinite(cap) ? cap / poolPrice : NaN;
  const hasSupply = Number.isFinite(supply) && supply > 0;

  // A partial read still draws the chart, but a count or a total from it would undercount.
  const unknown = day.chartError || Boolean(day.partial);
  return {
    ...day.pool,
    change1hPct: changePct(since(rangeSeconds('1h'))),
    volumeEth: unknown ? null : String(volume),
    trades: unknown ? null : rangePrints.length,
    range,
    interval,
    candles,
    marketCapCandles: hasSupply ? scaleCandles(candles, supply) : [],
    liquidityCandles: series(liquidity, opening(liquidity, day.openLiquidityEth ?? null)),
    windowStart,
    windowEnd: day.now,
    startPriceEth,
    day: unknown
      ? null
      : spotDayStats({ open: day.openPriceEth ?? null, points: spot, current: poolPrice, prints: since(DAY_SECONDS) }),
    activity: day.activity,
    chartError: day.chartError,
  };
}

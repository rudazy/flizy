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
  blockChunks,
  buildCandles,
  buildLevelCandles,
  bucketForRange,
  changePct,
  dayStats,
  intervalSpec,
  printFromSwap,
  rangeSeconds,
  scaleCandles,
  traderFromTransfers,
  type Candle,
  type ChartInterval,
  type ChartRange,
  type DayStats,
  type LevelPoint,
  type Print,
} from './tokenMarket';

const SWAP_ABI = [
  'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)',
  // The pool's reserves after every change (trades, adds, removes): the liquidity series.
  'event Sync(uint112 reserve0, uint112 reserve1)',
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
/** Log requests in flight at once. */
const CHUNK_PARALLEL = 3;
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
  startMarketCapEth: number | null;
  startLiquidityEth: number | null;
  /**
   * The chart's ends. A pool price only moves when somebody trades, so the line
   * starts at the last price before the window and runs to now at the pool price.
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
    | 'startMarketCapEth'
    | 'startLiquidityEth'
    | 'windowStart'
    | 'windowEnd'
    | 'startPriceEth'
    | 'day'
    | 'activity'
    | 'chartError'
  >;
  prints: Print[];
  /** The pool's ETH reserve after each Sync in the day, oldest first. */
  liquidity: LevelPoint[];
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
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId);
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
 * Swap and Sync logs over [from, to], in one request per chunk (the topics are
 * an OR), read in chunks GIWA accepts. A chunk refused twice is left out and
 * the others are kept, so one bad chunk cannot blank the chart; only when
 * every chunk fails does the read fail.
 */
async function swapLogs(provider: ethers.JsonRpcProvider, pair: string, from: number, to: number) {
  const topic = [iface.getEvent('Swap')!.topicHash, iface.getEvent('Sync')!.topicHash];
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

export async function loadFlzDay(): Promise<FlzDay> {
  const dex = getDexAddresses();
  return loadTokenDay({ token: dex.flz, pair: dex.pair, symbol: 'FLZ', decimals: 18 });
}

export async function loadTokenDay(target: TokenPool): Promise<TokenDay> {
  const chain = getWebChain();
  const dex = getDexAddresses();
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId);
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
    liquidity: [],
    activity: [],
    now: Math.floor(Date.now() / 1000),
    chartError: false,
    partial: false,
  };

  const pair = new ethers.Contract(target.pair, SWAP_ABI, provider);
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
    const head = await provider.getBlock('latest');
    if (!head) throw new Error('no head');
    const headNumber = head.number;
    const fromNumber = Math.max(0, headNumber - DAY_SECONDS);
    const start = await provider.getBlock(fromNumber);
    if (!start) throw new Error('no start');
    // Block times are interpolated between two real blocks instead of one
    // getBlock per trade. GIWA closes a block every second, so this is exact
    // to within a block; measuring both ends keeps it right if that changes.
    const secondsPerBlock = headNumber > fromNumber ? (head.timestamp - start.timestamp) / (headNumber - fromNumber) : 1;
    const timeOf = (blockNumber: number) => Math.round(head.timestamp - (headNumber - blockNumber) * secondsPerBlock);
    day.now = head.timestamp;

    const { logs, missed } = await swapLogs(provider, target.pair, fromNumber, headNumber);
    day.partial = missed > 0;
    const withPrints: Array<{ log: ethers.Log; print: Print }> = [];
    for (const log of logs) {
      let parsed: ethers.LogDescription | null = null;
      try {
        parsed = iface.parseLog(log);
      } catch {
        parsed = null;
      }
      if (parsed && parsed.name === 'Sync') {
        const reserveEth = (flzIs0 ? parsed.args.reserve1 : parsed.args.reserve0) as bigint;
        const value = Number(ethers.formatEther(reserveEth));
        if (Number.isFinite(value)) day.liquidity.push({ time: timeOf(log.blockNumber), value });
        continue;
      }
      if (!parsed || parsed.name !== 'Swap') continue;
      const print = printFromSwap({
        flzIsToken0: flzIs0,
        amount0In: parsed.args.amount0In as bigint,
        amount1In: parsed.args.amount1In as bigint,
        amount0Out: parsed.args.amount0Out as bigint,
        amount1Out: parsed.args.amount1Out as bigint,
        time: timeOf(log.blockNumber),
        tokenDecimals: target.decimals,
      });
      if (print) withPrints.push({ log, print });
    }
    day.prints = withPrints.map((w) => w.print);

    // Who traded, for the newest trades only: one receipt each.
    const plumbing = [target.pair, dex.dexRouter, dex.feeRouter, dex.wrappedNative];
    const transferTopic = erc20.getEvent('Transfer')!.topicHash;
    const latest = withPrints.slice(-ACTIVITY_ROWS).reverse();
    day.activity = await inBatches(latest, 5, async ({ log, print }) => {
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
  const before = day.prints.filter((p) => p.time < windowStart);
  const poolPrice = day.pool.priceEth == null ? null : Number(day.pool.priceEth);
  // The last trade before the window set the price the window opened at. With
  // none in the day, the first trade inside it is the best known opening; with
  // no trade at all the pool price has not moved.
  const startPriceEth = before.length
    ? before[before.length - 1].priceEth
    : windowPrints.length
      ? windowPrints[0].priceEth
      : poolPrice;
  const volume = rangePrints.reduce((total, p) => total + (Number.isFinite(p.volumeEth) && p.volumeEth > 0 ? p.volumeEth : 0), 0);
  const candles = buildCandles(windowPrints, spec.bucketSec);

  // Market cap is price times the fixed supply; the supply is the ratio of the
  // two figures already read from the pool, so no further read is needed.
  const cap = day.pool.marketCapEth == null ? NaN : Number(day.pool.marketCapEth);
  const supply = poolPrice && poolPrice > 0 && Number.isFinite(cap) ? cap / poolPrice : NaN;
  const marketCapCandles = Number.isFinite(supply) && supply > 0 ? scaleCandles(candles, supply) : [];

  // Liquidity opens at the last level before the window; with no Sync in the
  // whole day the pool has not changed and today's level holds throughout.
  const levelBefore = day.liquidity.filter((p) => p.time < windowStart);
  const inWindow = day.liquidity.filter((p) => p.time >= windowStart);
  const currentLiquidity = day.pool.liquidityEth == null ? null : Number(day.pool.liquidityEth);
  const startLiquidityEth = levelBefore.length
    ? levelBefore[levelBefore.length - 1].value
    : inWindow.length
      ? null
      : currentLiquidity;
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
    marketCapCandles,
    liquidityCandles: buildLevelCandles(inWindow, spec.bucketSec, startLiquidityEth),
    startMarketCapEth: startPriceEth != null && Number.isFinite(supply) && supply > 0 ? startPriceEth * supply : null,
    startLiquidityEth,
    windowStart,
    windowEnd: day.now,
    startPriceEth,
    day: unknown ? null : dayStats(since(DAY_SECONDS)),
    activity: day.activity,
    chartError: day.chartError,
  };
}

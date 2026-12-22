/**
 * The token page chart and its 24-hour figures.
 *
 * What is pinned: every price is the pool's own after a reserve change, not a
 * trade's average; the day's opening price is rebuilt exactly from its first
 * Sync and the Swap, Mint or Burn that caused it, and is null (not guessed)
 * when that partner is missing; the 24-hour change runs from that opening to
 * the price now, and high and low cover the opening, every price in the day
 * and now; candles fill every bucket of the window so the last one ends on
 * the price now; market cap is price candles times the supply; the six candle
 * sizes, each over the whole day; the route only passes a known interval; the
 * pool read asks for the four events in one request per chunk; the chart uses
 * Lightweight Charts with grey volume and its TradingView mark in neutral
 * greys; the page keeps Buy and Sell
 * straight after the chart, with the figures above it.
 *
 * Run: node --test test/tokenChartViews.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { ethers } = require('ethers');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WEB_LIB = pathToFileURL(path.join(ROOT, 'web', 'lib') + path.sep).href;

// Next resolves extensionless relative imports inside web/lib; plain node does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || '';
    if (parent.startsWith(WEB_LIB) && specifier.startsWith('.') && !path.extname(specifier)) {
      const candidate = new URL(`${specifier}.ts`, parent);
      if (fs.existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

let market;
let server;

before(async () => {
  market = await import('../web/lib/tokenMarket.ts');
  server = await import('../web/lib/tokenMarketServer.ts');
});

const ONE = 10n ** 18n;
const NOW = 1_800_000_000;
const close = (a, b) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b));

const pairIface = new ethers.Interface([
  'event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)',
  'event Sync(uint112 reserve0, uint112 reserve1)',
  'event Mint(address indexed sender, uint amount0, uint amount1)',
  'event Burn(address indexed sender, uint amount0, uint amount1, address indexed to)',
]);
const WHO = '0x' + '9'.repeat(40);

function log(name, args, blockNumber, index, tx) {
  const enc = pairIface.encodeEventLog(name, args);
  return { blockNumber, index, transactionHash: tx, topics: enc.topics, data: enc.data };
}

/** Token is token0, ETH is token1; a block is a second. */
const OPTS = { tokenIs0: true, decimals: 18, timeOf: (b) => b, currentPriceEth: 0.02, currentLiquidityEth: 10 };

describe('reading a day of pair logs', () => {
  it('rebuilds the opening from the first Sync and its Swap, and prices every Sync', () => {
    // Before: 1,000 tokens and 10 ETH (0.01 ETH each). A buy pays 1 ETH in and takes 90.9... tokens out.
    const out = (1000n * ONE * 1n) / 11n; // keeps 1000/1.1 tokens after, near the V2 curve
    const after1 = { r0: 1000n * ONE - out, r1: 11n * ONE };
    const logs = [
      // Out of order on purpose: the reader sorts by block and index.
      log('Sync', [after1.r0 + 5n * ONE, after1.r1 - ONE / 2n], 200, 0, '0xbb'),
      log('Sync', [after1.r0, after1.r1], 100, 3, '0xaa'),
      log('Swap', [WHO, 0n, ONE, out, 0n, WHO], 100, 4, '0xaa'),
      log('Swap', [WHO, 5n * ONE, 0n, 0n, ONE / 2n, WHO], 200, 1, '0xbb'),
    ];
    const day = server.poolDayFromLogs(logs, OPTS);
    assert.ok(close(day.openPriceEth, 0.01), `opening ${day.openPriceEth}`);
    assert.ok(close(day.openLiquidityEth, 10));
    assert.equal(day.spot.length, 2);
    assert.deepEqual(day.spot.map((p) => p.time), [100, 200]);
    assert.ok(close(day.spot[0].value, Number(ethers.formatEther((after1.r1 * ONE) / after1.r0))));
    assert.deepEqual(day.liquidity.map((p) => p.value), [11, 10.5]);
    assert.equal(day.withPrints.length, 2);
    assert.deepEqual(day.withPrints.map((w) => w.print.side), ['buy', 'sell']);
  });

  it('rebuilds the opening from a Mint or a Burn too', () => {
    const minted = server.poolDayFromLogs(
      [log('Sync', [1100n * ONE, 11n * ONE], 5, 0, '0x01'), log('Mint', [WHO, 100n * ONE, ONE], 5, 1, '0x01')],
      OPTS
    );
    assert.ok(close(minted.openPriceEth, 0.01));
    assert.ok(close(minted.openLiquidityEth, 10));
    const burned = server.poolDayFromLogs(
      [log('Sync', [900n * ONE, 9n * ONE], 5, 0, '0x02'), log('Burn', [WHO, 100n * ONE, ONE, WHO], 5, 1, '0x02')],
      OPTS
    );
    assert.ok(close(burned.openPriceEth, 0.01));
    assert.ok(close(burned.openLiquidityEth, 10));
  });

  it('with no change in the day, the pool held today all day', () => {
    const day = server.poolDayFromLogs([], OPTS);
    assert.equal(day.openPriceEth, 0.02);
    assert.equal(day.openLiquidityEth, 10);
    assert.deepEqual(day.spot, []);
  });

  it('does not guess the opening when the first Sync has no partner', () => {
    const bare = server.poolDayFromLogs([log('Sync', [1000n * ONE, 10n * ONE], 5, 0, '0x03')], OPTS);
    assert.equal(bare.openPriceEth, null);
    assert.equal(bare.openLiquidityEth, null);
    // A Swap in another transaction is not its partner.
    const other = server.poolDayFromLogs(
      [log('Sync', [1000n * ONE, 10n * ONE], 5, 0, '0x04'), log('Swap', [WHO, 0n, ONE, ONE, 0n, WHO], 5, 1, '0x05')],
      OPTS
    );
    assert.equal(other.openPriceEth, null);
  });

  it('reads ETH as token0 the other way round', () => {
    const day = server.poolDayFromLogs(
      [log('Sync', [11n * ONE, 1100n * ONE], 5, 0, '0x06'), log('Mint', [WHO, ONE, 100n * ONE], 5, 1, '0x06')],
      { ...OPTS, tokenIs0: false }
    );
    assert.ok(close(day.openPriceEth, 0.01));
    assert.ok(close(day.spot[0].value, 0.01));
  });
});

describe('pool price helpers', () => {
  it('undoes a swap, a mint and a burn, and refuses a negative result', () => {
    const after = { r0: 100n, r1: 50n };
    assert.deepEqual(market.reservesBefore(after, { kind: 'swap', amount0In: 10n, amount1In: 0n, amount0Out: 0n, amount1Out: 5n }), { r0: 90n, r1: 55n });
    assert.deepEqual(market.reservesBefore(after, { kind: 'mint', amount0: 10n, amount1: 5n }), { r0: 90n, r1: 45n });
    assert.deepEqual(market.reservesBefore(after, { kind: 'burn', amount0: 10n, amount1: 5n }), { r0: 110n, r1: 55n });
    assert.equal(market.reservesBefore(after, { kind: 'mint', amount0: 101n, amount1: 0n }), null);
  });

  it('prices by decimals, and an empty side has no price', () => {
    const six = market.poolLevels({ r0: 1000n * 10n ** 6n, r1: 10n * ONE }, true, 6);
    assert.ok(close(six.priceEth, 0.01));
    assert.equal(six.liquidityEth, 10);
    assert.equal(market.poolLevels({ r0: 0n, r1: ONE }, true, 18).priceEth, null);
  });

  it('fills every bucket of the window, holding the last close', () => {
    const filled = market.fillCandles(
      [{ time: 120, open: 2, high: 3, low: 2, close: 3, volumeEth: 1 }],
      60,
      30,
      250,
      2
    );
    assert.deepEqual(filled.map((c) => [c.time, c.open, c.close]), [
      [0, 2, 2],
      [60, 2, 2],
      [120, 2, 3],
      [180, 3, 3],
      [240, 3, 3],
    ]);
    assert.deepEqual(market.fillCandles([], 60, 0, 120, null), [], 'nothing is drawn before a known level');
    assert.throws(() => market.fillCandles([], 1, 0, 10_000, 1));
  });

  it('adds each swap to the candle of its bucket', () => {
    const c = market.addVolume(
      [
        { time: 0, open: 1, high: 1, low: 1, close: 1, volumeEth: 9 },
        { time: 60, open: 1, high: 1, low: 1, close: 1, volumeEth: 0 },
      ],
      [
        { time: 10, priceEth: 1, volumeEth: 2 },
        { time: 20, priceEth: 1, volumeEth: 3 },
        { time: 70, priceEth: 1, volumeEth: 1 },
        { time: 500, priceEth: 1, volumeEth: 7 },
      ],
      60
    );
    assert.deepEqual(c.map((x) => x.volumeEth), [5, 1]);
  });

  it('works out the 24-hour figures from the opening to now', () => {
    const stats = market.spotDayStats({
      open: 0.01,
      points: [
        { time: 1, value: 0.012 },
        { time: 2, value: 0.008 },
      ],
      current: 0.011,
      prints: [
        { time: 1, priceEth: 0.0115, volumeEth: 1, side: 'buy' },
        { time: 2, priceEth: 0.009, volumeEth: 0.5, side: 'sell' },
      ],
    });
    assert.ok(close(stats.changePct, 10));
    assert.equal(stats.high, 0.012);
    assert.equal(stats.low, 0.008);
    assert.equal(stats.volumeEth, 1.5);
    assert.deepEqual([stats.trades, stats.buys, stats.sells], [2, 1, 1]);
  });

  it('a quiet day states no change, and high and low are the one price', () => {
    const stats = market.spotDayStats({ open: 0.02, points: [], current: 0.02, prints: [] });
    assert.equal(stats.changePct, null);
    assert.equal(stats.high, 0.02);
    assert.equal(stats.low, 0.02);
    assert.equal(stats.trades, 0);
  });

  it('an unknown opening states no change, but still the prices seen', () => {
    const stats = market.spotDayStats({ open: null, points: [{ time: 1, value: 3 }], current: 2, prints: [] });
    assert.equal(stats.changePct, null);
    assert.equal(stats.high, 3);
    assert.equal(stats.low, 2);
  });
});

describe('candle sizes', () => {
  it('offers the six sizes the page shows, and refuses others', () => {
    assert.deepEqual(market.CHART_INTERVALS, ['1m', '5m', '15m', '1h', '4h', '1d']);
    assert.equal(market.isChartInterval('15m'), true);
    assert.equal(market.isChartInterval('1w'), false);
    assert.equal(market.isChartInterval(''), false);
  });

  it('draws every size over the whole 24-hour read, as the design does', () => {
    const spec = market.CHART_INTERVALS.map((i) => market.intervalSpec(i));
    assert.deepEqual(
      spec.map((s) => s.bucketSec),
      [60, 300, 900, 3600, 14400, 86400]
    );
    for (const s of spec) assert.equal(s.windowSec, 86400);
    // The widest (1m) stays inside fillCandles' guard.
    assert.ok(86400 / 60 + 1 <= 2000);
  });

  it('level candles open where the last level closed, and leave quiet buckets to the fill', () => {
    const candles = market.buildLevelCandles(
      [
        { time: 130, value: 5 },
        { time: 100, value: 4 },
        { time: 400, value: 3 },
      ],
      60,
      2
    );
    assert.deepEqual(candles, [
      { time: 60, open: 2, high: 4, low: 2, close: 4, volumeEth: 0 },
      { time: 120, open: 4, high: 5, low: 4, close: 5, volumeEth: 0 },
      { time: 360, open: 5, high: 5, low: 3, close: 3, volumeEth: 0 },
    ]);
    assert.throws(() => market.buildLevelCandles([], 0, null));
  });

  it('scales candles by a positive factor only', () => {
    const [c] = market.scaleCandles([{ time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volumeEth: 3 }], 10);
    assert.deepEqual(c, { time: 0, open: 10, high: 20, low: 5, close: 15, volumeEth: 3 });
    assert.deepEqual(market.scaleCandles([{ time: 0, open: 1, high: 1, low: 1, close: 1, volumeEth: 0 }], 0), []);
  });
});

/**
 * A day with three trades: the pool opened at 0.01 and moved to 0.012, 0.015
 * and 0.02 (now). Liquidity 7, 8, 9, 10 the same way.
 */
function day(overrides = {}) {
  return {
    pool: {
      symbol: 'FLZ',
      name: 'Flizy',
      address: '0x' + '1'.repeat(40),
      pair: '0x' + '2'.repeat(40),
      chainName: 'GIWA Sepolia',
      explorerBaseUrl: 'https://example.invalid',
      priceEth: '0.02',
      flzPerEth: '50',
      reserveEth: '10',
      reserveFlz: '500',
      // 1,000 tokens at 0.02 ETH.
      marketCapEth: '20',
      liquidityEth: '10',
    },
    prints: [
      { time: NOW - 20 * 3600, priceEth: 0.011, volumeEth: 1, side: 'buy', flzAmount: 100 },
      { time: NOW - 3 * 3600, priceEth: 0.014, volumeEth: 2, side: 'buy', flzAmount: 133 },
      { time: NOW - 30 * 60, priceEth: 0.018, volumeEth: 3, side: 'buy', flzAmount: 150 },
    ],
    spot: [
      { time: NOW - 20 * 3600, value: 0.012 },
      { time: NOW - 3 * 3600, value: 0.015 },
      { time: NOW - 30 * 60, value: 0.02 },
    ],
    liquidity: [
      { time: NOW - 20 * 3600, value: 8 },
      { time: NOW - 3 * 3600, value: 9 },
      { time: NOW - 30 * 60, value: 10 },
    ],
    openPriceEth: 0.01,
    openLiquidityEth: 7,
    activity: [],
    now: NOW,
    chartError: false,
    partial: false,
    ...overrides,
  };
}

describe('snapshotFor', () => {
  it('states the 24-hour change, high and low from pool prices, not trade averages', () => {
    const snap = server.snapshotFor(day(), '1d', '1h');
    assert.ok(close(snap.day.changePct, 100), 'from 0.01 at the open to 0.02 now');
    assert.equal(snap.day.high, 0.02);
    assert.equal(snap.day.low, 0.01);
    assert.equal(snap.day.volumeEth, 6);
    assert.equal(snap.day.trades, 3);
  });

  it('the last candle ends on the price now, and every bucket is drawn', () => {
    for (const interval of market.CHART_INTERVALS) {
      const snap = server.snapshotFor(day(), '1d', interval);
      const { bucketSec, windowSec } = market.intervalSpec(interval);
      const last = snap.candles[snap.candles.length - 1];
      assert.equal(last.close, 0.02, interval);
      const expected = Math.floor(NOW / bucketSec) - Math.floor((NOW - windowSec) / bucketSec) + 1;
      assert.equal(snap.candles.length, expected, interval);
    }
  });

  it('a short window opens at the last pool price before it', () => {
    const snap = server.snapshotFor(day(), '1h');
    assert.equal(snap.startPriceEth, 0.015);
    assert.equal(snap.candles[0].open, 0.015);
    assert.equal(snap.candles.reduce((t, c) => t + c.volumeEth, 0), 3, 'only the window\'s swap is in its bars');
  });

  it('the trade and volume figures follow the range, not the candle size', () => {
    const snap = server.snapshotFor(day(), '1d', '1m');
    assert.equal(snap.trades, 3);
    assert.equal(snap.volumeEth, '6');
    assert.equal(snap.candles.length, 1441);
  });

  it('a window that starts with the day opens at the day\'s opening', () => {
    const snap = server.snapshotFor(day(), '1d', '15m');
    assert.equal(snap.startPriceEth, 0.01);
    assert.equal(snap.liquidityCandles[0].open, 7);
    assert.equal(snap.liquidityCandles[snap.liquidityCandles.length - 1].close, 10);
  });

  it('market cap is the price candles times the supply', () => {
    const snap = server.snapshotFor(day(), '1d', '1h');
    assert.equal(snap.marketCapCandles.length, snap.candles.length);
    snap.candles.forEach((c, i) => assert.ok(close(snap.marketCapCandles[i].close, c.close * 1000)));
  });

  it('without an interval draws the range', () => {
    const snap = server.snapshotFor(day(), '1h');
    assert.equal(snap.interval, null);
    assert.equal(snap.windowStart, NOW - 3600);
    assert.equal(snap.trades, 1);
    assert.equal(snap.volumeEth, '3');
  });

  it('a partial read states no figures, and no price means no cap', () => {
    assert.equal(server.snapshotFor(day({ partial: true }), '1d', '1h').day, null);
    const unpriced = day();
    unpriced.pool = { ...unpriced.pool, priceEth: null, marketCapEth: null };
    assert.deepEqual(server.snapshotFor(unpriced, '1d', '1h').marketCapCandles, []);
  });
});

describe('wiring', () => {
  it('the route passes only a known interval', () => {
    const route = read('web/app/api/tokens/[symbol]/route.ts');
    assert.match(route, /return isChartInterval\(raw\) \? raw : null;/);
    assert.equal((route.match(/snapshotFor\(day, range, intervalOf\(req\)\)/g) || []).length, 2);
  });

  it('the pool read asks for the four events in one request per chunk', () => {
    const src = read('web/lib/tokenMarketServer.ts');
    assert.match(src, /const topic = \['Swap', 'Sync', 'Mint', 'Burn'\]\.map\(\(name\) => iface\.getEvent\(name\)!\.topicHash\);/);
    assert.match(src, /topics: \[topic\]/);
    assert.match(src, /const read = poolDayFromLogs\(logs, \{/);
  });

  it('the chart is Lightweight Charts, pinned, with grey volume and the TradingView mark in greys', () => {
    const pkg = JSON.parse(read('web/package.json'));
    assert.equal(pkg.dependencies['lightweight-charts'], '5.4.0');
    const chart = read('web/components/TokenChart.tsx');
    assert.match(chart, /attributionLogo: true,/);
    assert.match(chart, /import\('lightweight-charts'\)/, 'loaded in the browser only');
    assert.match(chart, /const VOLUME_BAR = '#3a3a3a';/);
    const css = read('web/app/globals.css');
    assert.match(css, /a#tv-attr-logo \{\r?\n  --fill: #d1d1d1 !important;\r?\n  --stroke: #101010 !important;\r?\n\}/);
  });

  it('the page keeps Buy and Sell straight after the chart, with the figures above it', () => {
    const page = read('web/components/TokenDetail.tsx');
    const figures = page.indexOf('{/* Figures */}');
    const chart = page.indexOf('{/* Chart */}');
    const trade = page.indexOf('{/* Trade */}');
    const tabs = page.indexOf('{/* Tabs */}');
    assert.ok(figures > 0 && figures < chart && chart < trade && trade < tabs);
    assert.match(page, /\?range=1d&interval=\$\{which\}/);
  });
});

/**
 * The token page chart: candle sizes, and the Price, Market Cap and Liquidity
 * views.
 *
 * What is pinned: the six candle sizes and the window each draws; liquidity
 * candles open where the last level closed and leave quiet buckets out; market
 * cap is the price candles times the fixed supply; snapshotFor without an
 * interval is unchanged, and with one keeps the trade and volume figures on
 * the requested range; the route only passes a known interval; the pool read
 * asks for Sync logs alongside Swap; the page keeps Buy and Sell straight
 * after the chart, with the figures above it.
 *
 * Run: node --test test/tokenChartViews.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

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

const NOW = 1_800_000_000;

/** A day with three trades and three Syncs, priced and sized by hand. */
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
      { time: NOW - 20 * 3600, priceEth: 0.01, volumeEth: 1, side: 'buy', flzAmount: 100 },
      { time: NOW - 3 * 3600, priceEth: 0.015, volumeEth: 2, side: 'buy', flzAmount: 133 },
      { time: NOW - 30 * 60, priceEth: 0.02, volumeEth: 3, side: 'buy', flzAmount: 150 },
    ],
    liquidity: [
      { time: NOW - 20 * 3600, value: 7 },
      { time: NOW - 3 * 3600, value: 9 },
      { time: NOW - 30 * 60, value: 10 },
    ],
    activity: [],
    now: NOW,
    chartError: false,
    partial: false,
    ...overrides,
  };
}

describe('candle sizes', () => {
  it('offers the six sizes the page shows, and refuses others', () => {
    assert.deepEqual(market.CHART_INTERVALS, ['1m', '5m', '15m', '1h', '4h', '1d']);
    assert.equal(market.isChartInterval('15m'), true);
    assert.equal(market.isChartInterval('1w'), false);
    assert.equal(market.isChartInterval(''), false);
  });

  it('draws each size over a window the 24-hour read covers', () => {
    const spec = Object.fromEntries(market.CHART_INTERVALS.map((i) => [i, market.intervalSpec(i)]));
    assert.deepEqual(spec['1m'], { bucketSec: 60, windowSec: 7200 });
    assert.deepEqual(spec['5m'], { bucketSec: 300, windowSec: 43200 });
    for (const i of ['15m', '1h', '4h', '1d']) assert.equal(spec[i].windowSec, 86400);
    assert.equal(spec['1d'].bucketSec, 86400);
    for (const s of Object.values(spec)) assert.ok(s.windowSec <= 86400 && s.windowSec / s.bucketSec <= 150);
  });
});

describe('level candles', () => {
  it('opens each candle where the last level closed, and leaves quiet buckets out', () => {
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
  });

  it('with no level before the window, the first event opens its own candle', () => {
    const [c] = market.buildLevelCandles([{ time: 10, value: 6 }], 60, null);
    assert.equal(c.open, 6);
  });

  it('refuses a bad bucket and drops bad points', () => {
    assert.throws(() => market.buildLevelCandles([], 0, null));
    assert.deepEqual(market.buildLevelCandles([{ time: NaN, value: 1 }, { time: 1, value: -1 }], 60, null), []);
  });

  it('scales candles by a positive factor only', () => {
    const [c] = market.scaleCandles([{ time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volumeEth: 3 }], 10);
    assert.deepEqual(c, { time: 0, open: 10, high: 20, low: 5, close: 15, volumeEth: 3 });
    assert.deepEqual(market.scaleCandles([{ time: 0, open: 1, high: 1, low: 1, close: 1, volumeEth: 0 }], 0), []);
    assert.deepEqual(market.scaleCandles([{ time: 0, open: 1, high: 1, low: 1, close: 1, volumeEth: 0 }], NaN), []);
  });
});

describe('snapshotFor', () => {
  it('without an interval draws the range exactly as before', () => {
    const snap = server.snapshotFor(day(), '1h');
    assert.equal(snap.interval, null);
    assert.equal(snap.windowStart, NOW - 3600);
    assert.deepEqual(snap.candles, market.buildCandles([day().prints[2]], market.bucketForRange('1h')));
    assert.equal(snap.trades, 1);
    assert.equal(snap.volumeEth, '3');
  });

  it('with an interval draws its window, but counts trades over the range', () => {
    const snap = server.snapshotFor(day(), '1d', '1m');
    assert.equal(snap.interval, '1m');
    assert.equal(snap.windowStart, NOW - 7200);
    assert.equal(snap.candles.length, 1);
    assert.equal(snap.startPriceEth, 0.015, 'the window opens at the last trade before it');
    assert.equal(snap.trades, 3, 'the figures are the day, not the drawn window');
    assert.equal(snap.volumeEth, '6');
  });

  it('market cap is the price candles times the supply', () => {
    const snap = server.snapshotFor(day(), '1d', '1h');
    assert.equal(snap.marketCapCandles.length, snap.candles.length);
    snap.candles.forEach((c, i) => {
      assert.ok(Math.abs(snap.marketCapCandles[i].close - c.close * 1000) < 1e-9);
    });
    assert.ok(Math.abs(snap.startMarketCapEth - 0.01 * 1000) < 1e-9);
  });

  it('liquidity opens at the last Sync before the window', () => {
    const snap = server.snapshotFor(day(), '1d', '1m');
    assert.equal(snap.startLiquidityEth, 9);
    assert.equal(snap.liquidityCandles.length, 1);
    assert.equal(snap.liquidityCandles[0].open, 9);
    assert.equal(snap.liquidityCandles[0].close, 10);
  });

  it('a day with no Sync holds today\'s liquidity, and no cap without a price', () => {
    const quiet = server.snapshotFor(day({ liquidity: [] }), '1d', '1h');
    assert.equal(quiet.startLiquidityEth, 10);
    assert.deepEqual(quiet.liquidityCandles, []);

    const unpriced = day();
    unpriced.pool = { ...unpriced.pool, priceEth: null, marketCapEth: null };
    const snap = server.snapshotFor(unpriced, '1d', '1h');
    assert.deepEqual(snap.marketCapCandles, []);
    assert.equal(snap.startMarketCapEth, null);
  });
});

describe('wiring', () => {
  it('the route passes only a known interval', () => {
    const route = read('web/app/api/tokens/[symbol]/route.ts');
    assert.match(route, /return isChartInterval\(raw\) \? raw : null;/);
    assert.equal((route.match(/snapshotFor\(day, range, intervalOf\(req\)\)/g) || []).length, 2);
  });

  it('the pool read asks for Sync with Swap, in one request per chunk', () => {
    const src = read('web/lib/tokenMarketServer.ts');
    assert.match(src, /'event Sync\(uint112 reserve0, uint112 reserve1\)'/);
    assert.match(src, /const topic = \[iface\.getEvent\('Swap'\)!\.topicHash, iface\.getEvent\('Sync'\)!\.topicHash\];/);
    assert.match(src, /topics: \[topic\]/);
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

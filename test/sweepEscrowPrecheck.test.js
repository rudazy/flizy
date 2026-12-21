/**
 * scripts/sweep-escrow.js refuses before planning when the OLD escrow does not
 * already cover the open claims in every asset, and prints the shortfall per
 * asset. The post-sweep coverage check is unchanged (test/sweepEscrow.test.js).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../scripts/sweep-escrow');

describe('escrow sweep pre-check', () => {
  it('passes when the old escrow covers every asset exactly or better', () => {
    assert.deepEqual(
      S.preSweepShortfalls([
        { key: 'native', label: 'ETH', liability: 100n, source: 100n },
        { key: '0xf', label: 'FLZ', liability: 5n, source: 9n },
      ]),
      []
    );
  });

  it('names every short asset with its shortfall', () => {
    assert.deepEqual(
      S.preSweepShortfalls([
        { key: 'native', label: 'ETH', liability: 100n, source: 60n },
        { key: '0xf', label: 'FLZ', liability: 5n, source: 9n },
        { key: '0xu', label: 'tUSD', liability: 50n, source: 0n },
      ]),
      [
        { key: 'native', label: 'ETH', shortfall: 40n },
        { key: '0xu', label: 'tUSD', shortfall: 50n },
      ]
    );
  });

  it('runs after the balances are read and before the plan, printing each shortfall and exiting', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'sweep-escrow.js'), 'utf8');
    const read = src.indexOf('provider.getBalance(source.address), provider.getBalance(dest)');
    const check = src.indexOf('const shortfalls = preSweepShortfalls(assets);');
    const plan = src.indexOf('const plan = planSweep({ assets, nativeGasCost });');
    assert.ok(read > 0 && check > read && plan > check);
    const block = src.slice(check, plan);
    assert.match(block, /console\.error\(`Refused: old escrow is short \$\{fmt\(row, s\.shortfall\)\} \$\{s\.label\}/);
    assert.match(block, /process\.exit\(1\);/);
  });
});

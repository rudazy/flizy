/**
 * Liquidity minimums (web/lib/liquiditySlippage.ts): 2% by default, exactly
 * the figures the route computed before; a requested slippage is bounded by
 * parseSlippageBps (0.1% to 5%); never zero; required by the remove helpers.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

let L;
before(async () => {
  L = await import('../web/lib/liquiditySlippage.ts');
});

describe('liquidity slippage', () => {
  it('defaults to 2% and accepts only 0.1% to 5%', () => {
    assert.equal(L.LIQUIDITY_DEFAULT_SLIPPAGE_BPS, 200);
    assert.equal(L.liquiditySlippageBps(undefined), 200);
    assert.equal(L.liquiditySlippageBps(''), 200);
    assert.equal(L.liquiditySlippageBps(10), 10);
    assert.equal(L.liquiditySlippageBps('500'), 500);
    for (const bad of [0, 9, 501, 1000, -5, 1.5, 'abc']) {
      assert.throws(() => L.liquiditySlippageBps(bad), RangeError, String(bad));
    }
  });

  it('gives exactly the old add minimum at the default', () => {
    for (const amount of [1n, 49n, 50n, 999n, 10n ** 18n, 123456789012345678901n]) {
      assert.equal(L.addMinimum(amount, 200), amount - amount / 50n, String(amount));
    }
  });

  it('gives exactly the old remove minimums at the default', () => {
    const position = { lpBalance: 7_777_777n, ethShareWei: 10n ** 17n + 3n, tokenShareWei: 5n * 10n ** 20n + 11n };
    for (const liq of [1n, 1000n, 3_333_333n, 7_777_777n]) {
      const got = L.removeMinimums(position, liq, 200);
      assert.equal(got.ethMin, (position.ethShareWei * liq * 98n) / (position.lpBalance * 100n));
      assert.equal(got.tokenMin, (position.tokenShareWei * liq * 98n) / (position.lpBalance * 100n));
    }
  });

  it('a tighter slippage raises the minimums, a wider one lowers them, and an add minimum is never zero', () => {
    const amount = 10n ** 18n;
    assert.ok(L.addMinimum(amount, 10) > L.addMinimum(amount, 200));
    assert.ok(L.addMinimum(amount, 500) < L.addMinimum(amount, 200));
    for (const amount of [1n, 2n, 99n]) assert.ok(L.addMinimum(amount, 500) > 0n);
    assert.deepEqual(L.removeMinimums({ lpBalance: 0n, ethShareWei: 1n, tokenShareWei: 1n }, 1n, 200), { ethMin: 0n, tokenMin: 0n });
  });
});

describe('liquidity route and helpers', () => {
  const route = read('web/app/api/swap/liquidity/route.ts');

  it('validates the slippage before taking the lock, with a fixed 400', () => {
    const slip = route.indexOf('slippageBps = liquiditySlippageBps(body.slippageBps);');
    const lock = route.indexOf('await tryAccountTxLock(');
    assert.ok(slip > 0 && slip < lock);
    assert.match(route, /return NextResponse\.json\(\{ error: 'Slippage must be between 0\.1% and 5%\.' \}, \{ status: 400 \}\);/);
  });

  it('uses the helper for both actions, refuses zero remove minimums, and returns the minimums', () => {
    assert.match(route, /const \{ ethMin, tokenMin \} = removeMinimums\(position, liquidityWei, slippageBps\);\n\s+if \(ethMin <= 0n \|\| tokenMin <= 0n\) \{/);
    assert.match(route, /const amountTokenMin = addMinimum\(tokenWei, slippageBps\);\n\s+const amountEthMin = addMinimum\(ethWei, slippageBps\);/);
    assert.equal(route.split('minimums: {').length - 1, 2, 'both responses carry the minimums');
    assert.doesNotMatch(route, /98n|\/ 50n/);
  });

  it('the remove helpers require both minimums: no silent zero', () => {
    const dex = read('web/lib/dexServer.ts');
    assert.doesNotMatch(dex, /amountTokenMin \?\? 0n|amountEthMin \?\? 0n|amountTokenMin\?: bigint|amountEthMin\?: bigint/);
  });
});

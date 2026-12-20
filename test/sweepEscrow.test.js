/**
 * scripts/sweep-escrow.js moves the claim escrow to a dedicated key. These
 * tests pin its decision logic with no network and no database: it sends
 * nothing unless the new escrow will cover every pending claim, per asset.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');

const S = require('../scripts/sweep-escrow');

const E = (n) => ethers.parseEther(String(n));
const FLZ = '0x' + 'f'.repeat(40);

describe('escrow sweep plan', () => {
  it('sends the old balance less gas when the new escrow then covers the liability', () => {
    const plan = S.planSweep({
      assets: [{ key: 'native', label: 'ETH', liability: E('1'), source: E('1.01'), dest: 0n }],
      nativeGasCost: E('0.001'),
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.rows[0].send, E('1.009'));
    assert.equal(plan.rows[0].after, E('1.009'));
    assert.equal(plan.rows[0].covered, true);
  });

  it('refuses the whole sweep when any asset would be short, even by one unit', () => {
    const plan = S.planSweep({
      assets: [
        { key: 'native', label: 'ETH', liability: E('1'), source: E('2'), dest: 0n },
        { key: FLZ, label: 'FLZ', liability: 1000n, source: 999n, dest: 0n },
      ],
      nativeGasCost: E('0.001'),
    });
    assert.equal(plan.ok, false);
    assert.deepEqual(plan.refusals, ['FLZ: new escrow would hold less than pending claims owe']);
  });

  it('counts what the new escrow already holds', () => {
    const plan = S.planSweep({
      assets: [{ key: FLZ, label: 'FLZ', liability: 1000n, source: 400n, dest: 600n }],
      nativeGasCost: 0n,
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.rows[0].after, 1000n);
  });

  it('refuses when gas would eat into what the claims are owed', () => {
    const plan = S.planSweep({
      assets: [{ key: 'native', label: 'ETH', liability: E('1'), source: E('1'), dest: 0n }],
      nativeGasCost: E('0.0001'),
    });
    assert.equal(plan.ok, false);
    assert.match(plan.refusals[0], /ETH: new escrow would hold less/);
  });

  it('refuses token transfers the old escrow cannot pay gas for', () => {
    const plan = S.planSweep({
      assets: [
        { key: 'native', label: 'ETH', liability: 0n, source: 10n, dest: 0n },
        { key: FLZ, label: 'FLZ', liability: 0n, source: 500n, dest: 0n },
      ],
      nativeGasCost: 100n,
    });
    assert.equal(plan.ok, false);
    assert.ok(plan.refusals.includes('the old escrow cannot pay gas for the token transfers'));
  });

  it('refuses an empty sweep instead of reporting success', () => {
    const plan = S.planSweep({ assets: [{ key: 'native', label: 'ETH', liability: 0n, source: 0n, dest: E('1') }], nativeGasCost: 1n });
    assert.equal(plan.ok, false);
    assert.deepEqual(plan.refusals, ['nothing to move']);
  });
});

describe('escrow sweep inputs', () => {
  it('sums open claims per asset in each asset unit', () => {
    const claims = [
      { id: 'a', status: 'pending', amount_eth: '0.5', asset: 'ETH', token_address: null },
      { id: 'b', status: 'pending', amount_eth: '0.25', asset: 'eth', token_address: null },
      { id: 'c', status: 'pending', amount_eth: '12.5', asset: 'FLZ', token_address: FLZ.toUpperCase().replace('0X', '0x') },
      { id: 'd', status: 'pending', amount_eth: '1', asset: 'FLZ', token_address: FLZ },
    ];
    const out = S.liabilityByAsset(claims, new Map([[FLZ, 6]]), ethers.parseUnits);
    assert.equal(out.get('native'), E('0.75'));
    assert.equal(out.get(FLZ), 13_500_000n);
  });

  it('refuses a token claim with no token address or unknown decimals', () => {
    assert.throws(() => S.liabilityByAsset([{ id: 'x', amount_eth: '1', asset: 'FLZ', token_address: null }], new Map(), ethers.parseUnits), /claim x is in FLZ with no token address/);
    assert.throws(() => S.liabilityByAsset([{ id: 'y', amount_eth: '1', asset: 'FLZ', token_address: FLZ }], new Map(), ethers.parseUnits), /no decimals/);
  });

  it('counts claims still processing', () => {
    assert.equal(S.processingCount([{ status: 'pending' }, { status: 'processing' }, { status: 'processing' }]), 2);
  });

  it('needs --chain-id, and only sends with --broadcast', () => {
    assert.throws(() => S.parseArgs([]), /--chain-id is required/);
    assert.throws(() => S.parseArgs(['--chain-id', 'x']), /--chain-id needs a number/);
    assert.throws(() => S.parseArgs(['--chain-id', '1', '--token', 'nope']), /--token needs a 0x address/);
    assert.throws(() => S.parseArgs(['--chain-id', '1', '--yes']), /unknown argument/);
    assert.deepEqual(S.parseArgs(['--chain-id', '91342']), { broadcast: false, chainId: 91342, tokens: [] });
    assert.equal(S.parseArgs(['--chain-id', '91342', '--broadcast']).broadcast, true);
  });
});

describe('escrow sweep script', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'sweep-escrow.js'), 'utf8');

  it('loads the production env only inside main, behind the flag', () => {
    const top = src.slice(0, src.indexOf('async function main('));
    assert.doesNotMatch(top, /loadRootEnvForScript|require\('\.\.\/lib\/(supabase|config|chains)'\)/);
    assert.match(src, /require\('\.\.\/lib\/prodEnvGuard'\)\.loadRootEnvForScript\('sweep-escrow\.js'\);/);
  });

  it('checks the keys, the chain and in-flight claims before any send', () => {
    const order = [
      'assertDistinctKeys();',
      'if (Number(network.chainId) !== args.chainId',
      'if (inFlight > 0) throw',
      'const plan = planSweep(',
      'if (!plan.ok)',
      'if (!args.broadcast)',
      'r.token.erc20.transfer(dest',
      'source.sendTransaction(',
    ].map((needle) => {
      const at = src.indexOf(needle);
      assert.ok(at > 0, needle);
      return at;
    });
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });

  it('never prints a key: no log line interpolates an env value, a derived key or a private key', () => {
    const logs = src.match(/console\.(log|error)\([^;]*\);/g) || [];
    assert.ok(logs.length > 5);
    for (const line of logs) {
      assert.doesNotMatch(line, /process\.env|derivedEscrowKey|privateKey|signingKey/, line);
    }
  });
});

/**
 * What escrow solvency means, pinned.
 *
 * assertEscrowSolvent used to compute two answers next to each other:
 *
 *   const ok = balance >= liability + extra + gas || balance >= liability + extra;  // unused
 *   return { ok: balance >= liability + extra, ... };                              // used
 *
 * The unused one was a tautology. Its first disjunct implies its second whenever
 * the gas buffer is not negative, so `A || B` collapsed to B, which is exactly
 * what was already being returned. Deleting it changed no behaviour, and these
 * tests are here so the two ideas cannot silently merge again: ok is about money
 * owed to users, strictOk is about also having gas for the next payout.
 *
 * Also covers the guard every escrow send goes through (escrowCanSend): gas is
 * never paid out of ETH other claims are owed, a token or NFT send included;
 * admins are alerted at most once per half hour per process; and the liability
 * total reads every open claim, past one 1000-row page.
 *
 * Run: node --test test/escrowSolvency.test.js
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { ethers } = require('ethers');

const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');

// A dedicated escrow key, so the fallback derivation from ops material is not
// exercised here and no real key is needed.
process.env.ESCROW_PRIVATE_KEY = `0x${'11'.repeat(32)}`;

let fake = createFakeSupabase({ claims: [] });
mockSupabaseModule({ from: (table) => fake.client.from(table) });

const { assertEscrowSolvent, getPendingClaimsLiability } = require('../lib/escrowWallet');
const { config } = require('../lib/config');

const GAS_BUFFER = config.gasBufferEth;

function providerWith(balanceEth) {
  return { getBalance: async () => ethers.parseEther(String(balanceEth)) };
}

function seedClaims(rows) {
  fake = createFakeSupabase({ claims: rows });
  mockSupabaseModule({ from: (table) => fake.client.from(table) });
}

describe('pending liability is what escrow owes users', () => {
  beforeEach(() => {
    seedClaims([
      { id: 'c1', amount_eth: '0.5', status: 'pending' },
      { id: 'c2', amount_eth: '0.25', status: 'processing' },
      { id: 'c3', amount_eth: '1.0', status: 'claimed' },
      { id: 'c4', amount_eth: '2.0', status: 'cancelled' },
    ]);
  });

  it('counts pending and processing, nothing else', async () => {
    const l = await getPendingClaimsLiability();
    assert.equal(l.count, 2);
    assert.equal(l.liabilityEth, '0.75');
  });

  it('does not count listed-token holds as ETH liability', async () => {
    seedClaims([
      { id: 'c1', amount_eth: '1.0', status: 'pending', asset: 'ETH' },
      {
        id: 'c2',
        amount_eth: '50',
        status: 'pending',
        asset: 'FLZ',
        token_address: '0x308be8f71DA695f18E70D2243A446e1fD1566BA6',
      },
    ]);
    const l = await getPendingClaimsLiability();
    assert.equal(l.count, 1);
    assert.equal(l.liabilityEth, '1.0');
  });
});

describe('ok answers "can escrow cover what it owes"', () => {
  beforeEach(() => {
    seedClaims([{ id: 'c1', amount_eth: '1.0', status: 'pending' }]);
  });

  it('is true when the balance exactly equals the liability', async () => {
    // The concrete case the two expressions were argued over: 1.0 owed, 1.0
    // held, no gas headroom at all. Solvent, and not ready for a payout.
    const s = await assertEscrowSolvent(providerWith('1.0'));
    assert.equal(s.ok, true);
    assert.equal(s.strictOk, false);
    assert.equal(s.shortfallEth, '0');
  });

  it('is false as soon as the balance is under the liability', async () => {
    const s = await assertEscrowSolvent(providerWith('0.9'));
    assert.equal(s.ok, false);
    assert.equal(s.strictOk, false);
    assert.equal(s.shortfallEth, '0.1');
  });

  it('is true with room to spare, and strict too', async () => {
    const s = await assertEscrowSolvent(providerWith('2.0'));
    assert.equal(s.ok, true);
    assert.equal(s.strictOk, true);
  });

  it('counts a hold being placed right now via extraWei', async () => {
    const extraWei = ethers.parseEther('0.5');
    const short = await assertEscrowSolvent(providerWith('1.2'), { extraWei });
    assert.equal(short.ok, false);
    assert.equal(short.shortfallEth, '0.3');

    const fine = await assertEscrowSolvent(providerWith('1.5'), { extraWei });
    assert.equal(fine.ok, true);
  });
});

describe('the deleted expression was equivalent to the kept one', () => {
  beforeEach(() => {
    seedClaims([{ id: 'c1', amount_eth: '1.0', status: 'pending' }]);
  });

  it('agrees on every balance either side of both thresholds', async () => {
    const gas = Number(GAS_BUFFER);
    const balances = ['0', '0.5', '0.999999', '1.0', String(1 + gas / 2), String(1 + gas), '1.5'];

    for (const balance of balances) {
      const s = await assertEscrowSolvent(providerWith(balance));
      const balanceWei = ethers.parseEther(balance);
      const owedWei = ethers.parseEther('1.0');
      const gasWei = ethers.parseEther(String(GAS_BUFFER));

      // What the dead line computed, spelled out
      const deadOk = balanceWei >= owedWei + gasWei || balanceWei >= owedWei;
      assert.equal(s.ok, deadOk, `balance=${balance}`);
      // And what it is actually equivalent to
      assert.equal(s.ok, balanceWei >= owedWei, `balance=${balance}`);
    }
  });

  it('keeps the gas question separate and answerable', async () => {
    // Between the two thresholds is the only interesting window, and it is the
    // one where ok and strictOk must disagree.
    const between = String(1 + Number(GAS_BUFFER) / 2);
    const s = await assertEscrowSolvent(providerWith(between));
    assert.equal(s.ok, true);
    assert.equal(s.strictOk, false);
  });
});

describe('an escrow send never pays gas out of claim money', () => {
  const { escrowCanSend, alertEscrowGasLow } = require('../lib/escrowWallet');
  const ADDR = new ethers.Wallet(process.env.ESCROW_PRIVATE_KEY).address;
  const gas = ethers.parseEther(String(GAS_BUFFER));

  beforeEach(() => {
    seedClaims([
      { id: 'eth-1', amount_eth: '0.001', status: 'pending' },
      { id: 'eth-2', amount_eth: '0.002', status: 'processing' },
      { id: 'tok-1', amount_eth: '50', status: 'processing', asset: 'FLZ', token_address: '0x308be8f71DA695f18E70D2243A446e1fD1566BA6' },
    ]);
  });

  it('a token send is refused when escrow ETH is all owed to native claims', async () => {
    // Holds exactly what the two ETH claims are owed: gas would come out of them.
    const r = await escrowCanSend(providerWith('0.003'), ADDR, { claimId: 'tok-1' });
    assert.deepEqual(r, { ok: false, holdShort: false });
    const fine = await escrowCanSend(providerWith(ethers.formatEther(ethers.parseEther('0.003') + gas)), ADDR, { claimId: 'tok-1' });
    assert.equal(fine.ok, true);
  });

  it('a native send needs every other ETH claim, its own amount and gas covered', async () => {
    const own = { claimId: 'eth-1', amountWei: ethers.parseEther('0.001') };
    // Covers this claim plus gas, the old check, but not eth-2 as well.
    const old = await escrowCanSend(providerWith(ethers.formatEther(ethers.parseEther('0.001') + gas)), ADDR, own);
    assert.equal(old.ok, false);
    assert.equal(old.holdShort, true, 'eth-2 is owed too, so escrow is short, not just low on gas');
    const fine = await escrowCanSend(providerWith(ethers.formatEther(ethers.parseEther('0.003') + gas)), ADDR, own);
    assert.equal(fine.ok, true);
  });

  it('says when escrow cannot even cover what it owes', async () => {
    const r = await escrowCanSend(providerWith('0.002'), ADDR, { claimId: 'eth-1', amountWei: ethers.parseEther('0.001') });
    assert.deepEqual(r, { ok: false, holdShort: true });
  });

  it('the claim being paid is counted once, whatever its status', async () => {
    // eth-2 is processing (taken for this payout): excluded, then added as its own amount.
    const balance = ethers.formatEther(ethers.parseEther('0.003') + gas);
    const r = await escrowCanSend(providerWith(balance), ADDR, { claimId: 'eth-2', amountWei: ethers.parseEther('0.002') });
    assert.equal(r.ok, true);
  });

  it('alerts admins at most once per half hour per process', async () => {
    const s = { escrowAddress: ADDR, balanceWei: 0n, owedWei: 1n, gasBufferWei: gas };
    const t0 = Date.now() + 10 * 60 * 60 * 1000;
    assert.equal(await alertEscrowGasLow(s, t0), true);
    assert.equal(await alertEscrowGasLow(s, t0 + 29 * 60 * 1000), false);
    assert.equal(await alertEscrowGasLow(s, t0 + 31 * 60 * 1000), true);
  });
});

describe('every escrow send goes through the guard', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  it('the bot refund and payout ask escrowCanSend, with no per-asset gas check left', () => {
    const src = read('lib/engine/executeClaim.js');
    assert.equal(src.match(/await escrowCanSend\(provider, escrow\.address/g).length, 2);
    assert.doesNotMatch(src, /escEth/);
  });

  it('the site checks every other open native claim before any escrow send', () => {
    const src = read('web/lib/claimPayout.ts');
    assert.match(src, /const owedWei = \(await nativeLiabilityExcept\(held\.id\)\) \+ ownWei;\n\s*if \(escEth < owedWei \+ gasBuffer\) \{/);
    assert.doesNotMatch(src, /escEth < gasBuffer|escEth < amountWei \+ gasBuffer/);
  });
});

describe('liability is summed past one 1000-row read', () => {
  it('counts every open claim, not just the first page', async () => {
    const rows = [];
    for (let i = 0; i < 2501; i += 1) rows.push({ id: `c${String(i).padStart(5, '0')}`, amount_eth: '0.001', status: 'pending' });
    seedClaims(rows);
    const l = await getPendingClaimsLiability();
    assert.equal(l.count, 2501);
    assert.equal(l.liabilityEth, '2.501');
  });
});

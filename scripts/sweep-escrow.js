/**
 * Move the claim escrow from the key derived from PRIVATE_KEY to a dedicated
 * ESCROW_PRIVATE_KEY.
 *
 * Until ESCROW_PRIVATE_KEY is set, the escrow key is derived from the ops key
 * (testnets only, lib/escrowWallet.js): one stolen key empties both. Setting
 * the dedicated key moves every escrow payout to a new address, so the funds
 * held for pending claims have to move with it. This script moves them.
 *
 * It refuses to move anything unless, for every asset, the new escrow's
 * balance plus what this sweep sends covers the full pending-claims liability
 * for that asset. A sweep that would leave a claim unpaid sends nothing.
 *
 * Dry run is the default and sends nothing:
 *   set FLIZY_ALLOW_PROD_ENV=1&& node scripts\sweep-escrow.js --chain-id 91342
 * Send, after reading the dry run:
 *   set FLIZY_ALLOW_PROD_ENV=1&& node scripts\sweep-escrow.js --chain-id 91342 --broadcast
 * Extra ERC-20s to move besides FLZ and the tokens pending claims are in:
 *   ... --token 0xTokenAddress --token 0xOther
 *
 * Order of work (claims are refused, never misdirected, while it runs:
 * every escrow payout checks the escrow balance against liability first):
 *   1. Generate the new key. Check it: node scripts\check-key-roles.js
 *   2. Put ESCROW_PRIVATE_KEY in the env this script reads. Dry run. Read it.
 *   3. Stop the bots: sudo systemctl stop flizy flizy-telegram flizy-discord
 *   4. Set ESCROW_PRIVATE_KEY on the VPS and in Vercel, and redeploy the site.
 *      Claim payouts are now refused until the new escrow is funded.
 *   5. Run with --broadcast. It re-checks everything, sends tokens first and
 *      the native balance last, then confirms the new escrow covers liability.
 *   6. Start the bots. The derived address keeps nothing that claims need.
 *
 * Refuses, before sending anything, when: the chain id does not match
 * --chain-id; any claim is 'processing' (a payout in flight from the old
 * escrow); ESCROW_PRIVATE_KEY is unset, shared with another role, or equal to
 * the derived key (lib/keyRoles.js); the OLD escrow does not already cover the
 * open claims in every asset (it prints the shortfall per asset: something is
 * wrong before the sweep, and moving funds would hide it); or the coverage
 * check on the new escrow fails.
 *
 * Prints addresses and amounts, never a key.
 */

const path = require('path');

/** Rows per page when reading claims (the PostgREST default cap). */
const PAGE = 1000;
/** Gas headroom on the fee quote, as a multiplier in percent. */
const GAS_HEADROOM_PCT = 200n;
const NATIVE_TRANSFER_GAS = 21_000n;

const OPEN_STATUSES = ['pending', 'processing'];

/** Parse argv. Throws on a malformed value. */
function parseArgs(argv) {
  const out = { broadcast: false, chainId: null, tokens: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--broadcast') out.broadcast = true;
    else if (a === '--chain-id') {
      const v = argv[i + 1];
      if (!/^\d+$/.test(String(v || ''))) throw new Error('--chain-id needs a number');
      out.chainId = Number(v);
      i += 1;
    } else if (a === '--token') {
      const v = String(argv[i + 1] || '');
      if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error('--token needs a 0x address');
      out.tokens.push(v);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (out.chainId === null) throw new Error('--chain-id is required, so the sweep cannot run on the wrong network');
  return out;
}

/**
 * Decide what to send, per asset. Pure: no network, no database.
 *
 * @param {{
 *   assets: Array<{ key: string, label: string, liability: bigint, source: bigint, dest: bigint }>,
 *   nativeGasCost: bigint,
 * }} input  asset key 'native' is the chain's own coin; liability, source and
 *           dest are in that asset's smallest unit. nativeGasCost is what every
 *           transfer of this sweep costs, paid by the source in native coin.
 * @returns {{ ok: boolean, rows: Array<{ key: string, label: string, liability: bigint, source: bigint, dest: bigint, send: bigint, after: bigint, covered: boolean }>, refusals: string[] }}
 */
function planSweep({ assets, nativeGasCost }) {
  const refusals = [];
  const rows = assets.map((a) => {
    let send = a.source;
    if (a.key === 'native') {
      send = a.source > nativeGasCost ? a.source - nativeGasCost : 0n;
    }
    const after = a.dest + send;
    const covered = after >= a.liability;
    if (!covered) refusals.push(`${a.label}: new escrow would hold less than pending claims owe`);
    return { ...a, send, after, covered };
  });
  const tokenSends = rows.some((r) => r.key !== 'native' && r.send > 0n);
  const native = rows.find((r) => r.key === 'native');
  if (tokenSends && native && native.source < nativeGasCost) {
    refusals.push('the old escrow cannot pay gas for the token transfers');
  }
  if (!rows.some((r) => r.send > 0n)) refusals.push('nothing to move');
  return { ok: refusals.length === 0, rows, refusals };
}

/**
 * Assets the OLD escrow does not cover before the sweep: its balance is below
 * what open claims owe in that asset. Pure.
 *
 * @param {Array<{ key: string, label: string, liability: bigint, source: bigint }>} assets
 * @returns {Array<{ key: string, label: string, shortfall: bigint }>}
 */
function preSweepShortfalls(assets) {
  return assets
    .filter((a) => a.source < a.liability)
    .map((a) => ({ key: a.key, label: a.label, shortfall: a.liability - a.source }));
}

/** Claims still in flight from the old escrow: their payout may be mid-send. */
function processingCount(claims) {
  return claims.filter((c) => c.status === 'processing').length;
}

/** Sum open claim amounts per asset key ('native' or lowercase token address). Amounts are human units. */
function liabilityByAsset(claims, decimalsByToken, parseUnits) {
  const out = new Map();
  for (const c of claims) {
    const token = c.token_address ? String(c.token_address).toLowerCase() : null;
    const asset = String(c.asset || 'ETH').toUpperCase();
    const native = !token && ['ETH', 'NATIVE', 'ETHER'].includes(asset);
    if (!native && !token) throw new Error(`claim ${c.id} is in ${asset} with no token address`);
    const key = native ? 'native' : token;
    const decimals = native ? 18 : decimalsByToken.get(token);
    if (decimals === undefined) throw new Error(`no decimals for token ${token}`);
    const amount = parseUnits(String(c.amount_eth), decimals);
    out.set(key, (out.get(key) || 0n) + amount);
  }
  return out;
}

async function readOpenClaims(supabase) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('claims')
      .select('id, status, amount_eth, asset, token_address')
      .in('status', OPEN_STATUSES)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`claims read failed: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // The root .env is production: read only with FLIZY_ALLOW_PROD_ENV=1 (lib/prodEnvGuard.js).
  require('../lib/prodEnvGuard').loadRootEnvForScript('sweep-escrow.js');
  const { ethers } = require('ethers');
  const { requireEnv } = require('../lib/config');
  const { getDefaultChain, explorerTxUrl } = require('../lib/chains');
  const { getSupabase } = require('../lib/supabase');
  const { assertDistinctKeys, derivedEscrowKey, normalizeKey } = require('../lib/keyRoles');

  requireEnv(['SUPABASE_URL', 'SUPABASE_KEY', 'PRIVATE_KEY']);
  if (!normalizeKey(process.env.ESCROW_PRIVATE_KEY)) throw new Error('ESCROW_PRIVATE_KEY must be set to the new escrow key');
  // Also refuses an escrow key that is the derived one, or another role's key.
  assertDistinctKeys();

  const chain = getDefaultChain();
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId);
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== args.chainId || chain.chainId !== args.chainId) {
    throw new Error(`chain id mismatch: --chain-id ${args.chainId}, configured ${chain.chainId}, node ${network.chainId}`);
  }

  const source = new ethers.Wallet(`0x${derivedEscrowKey(process.env.PRIVATE_KEY)}`, provider);
  const dest = new ethers.Wallet(process.env.ESCROW_PRIVATE_KEY).address;
  console.log(`Chain:        ${chain.name} (${chain.chainId})`);
  console.log(`Old escrow:   ${source.address} (derived from PRIVATE_KEY)`);
  console.log(`New escrow:   ${dest} (ESCROW_PRIVATE_KEY)`);
  console.log(`Mode:         ${args.broadcast ? 'BROADCAST' : 'dry run (nothing is sent)'}`);

  const claims = await readOpenClaims(getSupabase());
  const inFlight = processingCount(claims);
  if (inFlight > 0) throw new Error(`${inFlight} claim(s) are processing; wait until none are, with the bots stopped`);

  const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)', 'function symbol() view returns (string)', 'function transfer(address to, uint256 amount) returns (bool)'];
  const tokenSet = new Set(args.tokens.map((t) => t.toLowerCase()));
  if (chain.flzToken) tokenSet.add(String(chain.flzToken).toLowerCase());
  for (const c of claims) if (c.token_address) tokenSet.add(String(c.token_address).toLowerCase());

  const tokens = [];
  const decimalsByToken = new Map();
  for (const address of tokenSet) {
    const erc20 = new ethers.Contract(address, ERC20, source);
    const [decimals, symbol] = await Promise.all([erc20.decimals(), erc20.symbol()]);
    decimalsByToken.set(address, Number(decimals));
    tokens.push({ address, erc20, symbol, decimals: Number(decimals) });
  }
  const liability = liabilityByAsset(claims, decimalsByToken, ethers.parseUnits);

  const fee = await provider.getFeeData();
  const maxFee = ((fee.maxFeePerGas ?? fee.gasPrice ?? 0n) * GAS_HEADROOM_PCT) / 100n;
  if (maxFee === 0n) throw new Error('the node returned no fee quote');

  const assets = [];
  let tokenGas = 0n;
  for (const t of tokens) {
    const [src, dst] = await Promise.all([t.erc20.balanceOf(source.address), t.erc20.balanceOf(dest)]);
    if (src > 0n) tokenGas += await t.erc20.transfer.estimateGas(dest, src);
    assets.push({ key: t.address, label: `${t.symbol} (${t.address})`, liability: liability.get(t.address) || 0n, source: src, dest: dst, token: t });
  }
  const [srcNative, dstNative] = await Promise.all([provider.getBalance(source.address), provider.getBalance(dest)]);
  const nativeGasCost = (tokenGas + NATIVE_TRANSFER_GAS) * maxFee;
  assets.unshift({ key: 'native', label: chain.nativeSymbol || 'ETH', liability: liability.get('native') || 0n, source: srcNative, dest: dstNative });

  const fmt = (row, v) => (row.key === 'native' ? ethers.formatEther(v) : ethers.formatUnits(v, row.token.decimals));

  // The old escrow must already cover what it owes. If it does not, the books
  // and the chain disagree, and that has to be found before anything moves.
  const shortfalls = preSweepShortfalls(assets);
  if (shortfalls.length > 0) {
    for (const s of shortfalls) {
      const row = assets.find((a) => a.key === s.key);
      console.error(`Refused: old escrow is short ${fmt(row, s.shortfall)} ${s.label} against open claims (owed ${fmt(row, row.liability)}, held ${fmt(row, row.source)}).`);
    }
    process.exit(1);
  }

  const plan = planSweep({ assets, nativeGasCost });
  console.log(`Open claims:  ${claims.length}`);
  console.log(`Gas reserved: ${ethers.formatEther(nativeGasCost)} (fee quote x${Number(GAS_HEADROOM_PCT) / 100})`);
  for (const r of plan.rows) {
    console.log(`  ${r.label}: owed ${fmt(r, r.liability)}, old ${fmt(r, r.source)}, new ${fmt(r, r.dest)}, send ${fmt(r, r.send)}, new after ${fmt(r, r.after)} ${r.covered ? 'covers' : 'SHORT'}`);
  }
  if (!plan.ok) {
    for (const reason of plan.refusals) console.error(`Refused: ${reason}`);
    process.exit(1);
  }
  if (!args.broadcast) {
    console.log('Dry run complete. Nothing was sent. Re-run with --broadcast to move the funds.');
    return;
  }

  // Tokens first, while the old escrow still holds native coin for their gas.
  for (const r of plan.rows) {
    if (r.key === 'native' || r.send === 0n) continue;
    const tx = await r.token.erc20.transfer(dest, r.send, { maxFeePerGas: maxFee });
    await tx.wait(1);
    console.log(`  sent ${fmt(r, r.send)} ${r.token.symbol}: ${explorerTxUrl(chain, tx.hash)}`);
  }
  const native = plan.rows.find((r) => r.key === 'native');
  if (native.send > 0n) {
    // Recompute from the live balance: the token sends used part of the reserve.
    const left = await provider.getBalance(source.address);
    const cost = NATIVE_TRANSFER_GAS * maxFee;
    const value = left > cost ? left - cost : 0n;
    if (value > 0n) {
      const tx = await source.sendTransaction({ to: dest, value, gasLimit: NATIVE_TRANSFER_GAS, maxFeePerGas: maxFee, maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? undefined });
      await tx.wait(1);
      console.log(`  sent ${ethers.formatEther(value)} ${native.label}: ${explorerTxUrl(chain, tx.hash)}`);
    }
  }

  // Confirm from the chain, not from the plan.
  let short = 0;
  for (const r of plan.rows) {
    const now = r.key === 'native' ? await provider.getBalance(dest) : await r.token.erc20.balanceOf(dest);
    const ok = now >= r.liability;
    if (!ok) short += 1;
    console.log(`  after: ${r.label} new escrow ${fmt(r, now)} vs owed ${fmt(r, r.liability)} ${ok ? 'covers' : 'SHORT'}`);
  }
  if (short > 0) {
    console.error(`New escrow is short on ${short} asset(s). Fund it before starting the bots.`);
    process.exit(1);
  }
  console.log('Sweep complete: the new escrow covers every pending claim.');
}

// require.main is unreliable on Windows; compare the entry path instead.
const isMain = path.resolve(process.argv[1] || '') === __filename;
if (isMain) {
  main().catch((err) => {
    // Messages here name variables, statuses and addresses, never a key.
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, planSweep, preSweepShortfalls, processingCount, liabilityByAsset };

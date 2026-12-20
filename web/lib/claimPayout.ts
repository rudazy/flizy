/**
 * Web claim payout (Stage 1.4).
 *
 * Mirrors lib/engine/executeClaim.js executeClaimPayout for Vercel, which
 * builds web/ alone: a root lib/ file is loaded here only if it requires no
 * package (lib/claimEvents.js). Match rules stay the same as the bot:
 *   phone     → account must hold phone_e164 on some channel_identities row
 *   platform  → account must hold (channel, external_id)
 * Race: status pending → processing → claimed (or back to pending if pre-chain fail).
 *
 * Escrow signs with ESCROW_PRIVATE_KEY, or on a testnet only with the same
 * derived key as the bot (see getEscrowWallet).
 * Agent receive address uses the same derivation as chat (web/lib/agentWallet).
 */

import { ethers } from 'ethers';
import { getSupabase } from './supabase.ts';
import { notifyAllChannels } from './notifyChannels.ts';
import { saveIncomingPayment } from './incomingNotice.ts';
import { deriveAgentPrivateKey } from './agentWallet.ts';
import { predictGatorAddress } from './gatorAccount.ts';
import { getWebChain, type WebChain } from './dexServer.ts';
import { formatUsernameLabel } from './username.ts';
import {
  claimMatchesAccountKeys,
  claimViaLine,
  formatClaimClaimedNotice,
  isPlausiblePhoneDigits,
  matchErrorForClaim,
  normalizePhoneDigits,
  type ClaimMatchRow,
} from './claimMatch.ts';
import { parseEmail } from './email.ts';
import { isNativeClaim, claimAssetSymbol, nftTokenIdOf } from './claimAmount.ts';
import { withRelayerLock } from './relayerLock.ts';
import { recordClaimEvent } from '../../lib/claimEvents.js';
import { formatClaimAmount } from './claimAmount.ts';
import { assertDistinctKeys } from './keyRoles.ts';

const ERC20_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

const ERC721_ABI = [
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function transferFrom(address from, address to, uint256 tokenId)',
];

export type ClaimRow = ClaimMatchRow & {
  id: string;
  status: string;
  amount_eth: string | number;
  asset?: string | null;
  token_address?: string | null;
  nft_token_id?: string | null;
  from_account_id: string;
  claim_token?: string | null;
  chain_id?: number | null;
};

export type PayoutResult =
  | {
      ok: true;
      claim: ClaimRow;
      claimTxHash: string;
      explorerUrl: string | null;
    }
  | { ok: false; error: string; status?: number };

export {
  claimMatchesAccountKeys,
  claimViaLine,
  formatClaimClaimedNotice,
  matchErrorForClaim,
} from './claimMatch.ts';

/**
 * Chains on which deriving the escrow key from the ops key is acceptable, by
 * name and chain id. Mirror of DERIVED_ESCROW_OK_CHAINS in lib/escrowWallet.js.
 *
 * The derived key has its own address but not its own custody: whoever holds
 * PRIVATE_KEY can recompute it. That is tolerable on a testnet only, so on any
 * other chain ESCROW_PRIVATE_KEY is required. The chain id is checked as well as
 * the name because getWebChain() always names giwa_sepolia while GIWA_CHAIN_ID
 * can point the site at a different network.
 */
const DERIVED_ESCROW_OK_CHAINS = new Map<string, number>([['giwa_sepolia', 91342]]);

/** Said once per process, not per call. */
let warnedAboutDerivedEscrow = false;

/** Escrow signer. Prefer ESCROW_PRIVATE_KEY (dedicated key). */
export function getEscrowWallet(
  chain: Pick<WebChain, 'id' | 'chainId'>,
  provider?: ethers.Provider
): ethers.Wallet {
  assertDistinctKeys();
  const explicit = process.env.ESCROW_PRIVATE_KEY || '';
  let wallet: ethers.Wallet;
  if (explicit && !/^your_/i.test(explicit) && !explicit.includes('placeholder')) {
    wallet = new ethers.Wallet(explicit);
  } else {
    const ops = process.env.PRIVATE_KEY || '';
    if (!ops) {
      throw new Error('ESCROW_PRIVATE_KEY or PRIVATE_KEY required for claim payout');
    }

    // DEFAULT_CHAIN is the bot's chain selector. When the site carries it too,
    // it must name the same allowed chain the site is paying on.
    const chainKey = String(process.env.DEFAULT_CHAIN || chain.id || '');
    const allowedChainId = DERIVED_ESCROW_OK_CHAINS.get(chainKey);
    if (chainKey !== chain.id || allowedChainId === undefined || allowedChainId !== chain.chainId) {
      throw new Error(
        `ESCROW_PRIVATE_KEY is required on ${chainKey || 'this chain'} (chain id ${chain.chainId}). ` +
          'Escrow may only be derived from the ops key on a testnet, because deriving it means ' +
          'one stolen key empties both gas and every pending claim.'
      );
    }

    if (!warnedAboutDerivedEscrow) {
      warnedAboutDerivedEscrow = true;
      console.warn(
        `[escrow] ESCROW_PRIVATE_KEY is not set; the escrow key is derived from the ops key on ${chainKey}. ` +
          'One stolen key empties both. Set a dedicated ESCROW_PRIVATE_KEY.'
      );
    }

    const material = ethers.keccak256(ethers.toUtf8Bytes(`flizy:escrow:v1:${ops}`));
    wallet = new ethers.Wallet(material);
  }
  return provider ? wallet.connect(provider) : wallet;
}

function gasBufferWei(): bigint {
  const raw = process.env.GAS_BUFFER_ETH || '0.0001';
  try {
    return ethers.parseEther(String(raw));
  } catch {
    return ethers.parseEther('0.0001');
  }
}

/**
 * ETH escrow owes every open native claim except one: pending and processing,
 * as lib/escrowWallet.js getPendingClaimsLiability counts it.
 */
async function nativeLiabilityExcept(claimId: string): Promise<bigint> {
  const PAGE = 1000; // a read stops at 1000 rows: page, or the total comes up short
  let owed = 0n;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await getSupabase()
      .from('claims')
      .select('id, amount_eth, asset, token_address, nft_token_id')
      .in('status', ['pending', 'processing'])
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (row.id === claimId || !isNativeClaim(row)) continue;
      try {
        owed += ethers.parseEther(String(row.amount_eth));
      } catch {
        // a malformed row is skipped, as the bot does
      }
    }
    if (!data || data.length < PAGE) break;
  }
  return owed;
}

/** One escrow gas alert per server instance in this window. */
const GAS_ALERT_EVERY_MS = 30 * 60 * 1000;
let lastGasAlertAt = 0;

/** Tell every admin that escrow cannot pay gas without spending claim money. Never throws. */
async function alertEscrowGasLow(escrowAddress: string, balanceWei: bigint, owedWei: bigint, gasBuffer: bigint): Promise<void> {
  const now = Date.now();
  if (now - lastGasAlertAt < GAS_ALERT_EVERY_MS) return;
  lastGasAlertAt = now;
  const topUp = owedWei + gasBuffer - balanceWei;
  const text =
    `Claim escrow ${escrowAddress} is low on gas: it holds ${ethers.formatEther(balanceWei)} ETH ` +
    `and open claims are owed ${ethers.formatEther(owedWei)} ETH, with ${ethers.formatEther(gasBuffer)} ETH ` +
    `kept for gas. Send it at least ${ethers.formatEther(topUp > 0n ? topUp : 0n)} ETH. ` +
    'Claim payouts and refunds are refused until then.';
  console.error(`[escrow] ${text}`);
  try {
    const { data, error } = await getSupabase().from('accounts').select('id').eq('is_admin', true);
    if (error) throw new Error(error.message);
    for (const row of data || []) await notifyAllChannels(String(row.id), `Flizy escrow: ${text}`);
  } catch (err) {
    console.error('[escrow] admin notice failed:', err instanceof Error ? err.message : 'unknown error');
  }
}

/** Match keys this account can use for claim payout. */
export async function claimKeysForAccount(accountId: string): Promise<{
  phones: string[];
  identities: Array<{ channel: string; externalId: string }>;
  emails: string[];
}> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('channel_identities')
    .select('channel, external_id, phone_e164, display_handle')
    .eq('account_id', accountId);
  if (error) throw new Error(error.message);

  const phones: string[] = [];
  const identities: Array<{ channel: string; externalId: string; displayHandle?: string | null }> =
    [];
  const emails: string[] = [];

  for (const row of data || []) {
    const phone = normalizePhoneDigits(row.phone_e164);
    if (phone && isPlausiblePhoneDigits(phone) && !phones.includes(phone)) {
      phones.push(phone);
    }
    if (row.channel && row.external_id) {
      const ch = String(row.channel);
      const id = String(row.external_id).trim();
      const displayHandle = row.display_handle
        ? String(row.display_handle).replace(/^@+/, '')
        : null;
      if (id && !identities.some((i) => i.channel === ch && i.externalId === id)) {
        identities.push({ channel: ch, externalId: id, displayHandle });
      }
      // Synthetic key for pending-by-@username Telegram claims
      if (ch === 'telegram' && displayHandle) {
        const pendingId = `tguser:${displayHandle.toLowerCase()}`;
        if (!identities.some((i) => i.channel === ch && i.externalId === pendingId)) {
          identities.push({ channel: ch, externalId: pendingId, displayHandle });
        }
      }
    }
  }

  const { data: acc, error: aErr } = await supabase
    .from('accounts')
    .select('email, email_verified_at')
    .eq('id', accountId)
    .maybeSingle();
  if (aErr) throw new Error(aErr.message);
  const primary = parseEmail(acc?.email);
  // Unverified registration email must not unlock email claims.
  if (primary && acc?.email_verified_at) emails.push(primary);

  const { data: extra, error: eErr } = await supabase
    .from('account_emails')
    .select('email')
    .eq('account_id', accountId)
    .not('verified_at', 'is', null);
  if (eErr) {
    // Migration not applied yet: primary still works.
    if (!String(eErr.message || '').includes('account_emails') && eErr.code !== '42P01') {
      throw new Error(eErr.message);
    }
  } else {
    for (const row of extra || []) {
      const e = parseEmail(row.email);
      if (e && !emails.includes(e)) emails.push(e);
    }
  }

  return { phones, identities, emails };
}

async function claimerLabel(accountId: string): Promise<string> {
  const supabase = getSupabase();
  const { data } = await supabase
    .from('accounts')
    .select('username, display_name')
    .eq('id', accountId)
    .maybeSingle();
  const u = formatUsernameLabel(data?.username);
  if (u) return u;
  const n = data?.display_name ? String(data.display_name).trim() : '';
  return n || 'another Flizy user';
}

/**
 * Queue notify on every linked channel of the sender (bots drain the outbox).
 *
 * The body of this lives in lib/notifyChannels.ts now, shared with the trusted
 * destination notice. One outbox writer, so a fix to either reaches both.
 */
async function notifySenderClaimed(
  senderAccountId: string,
  body: string
): Promise<void> {
  await notifyAllChannels(senderAccountId, body);
}

async function ensureAgentAddress(accountId: string): Promise<string> {
  const supabase = getSupabase();
  const { data } = await supabase
    .from('accounts')
    .select('agent_wallet_address')
    .eq('id', accountId)
    .maybeSingle();
  if (data?.agent_wallet_address) return data.agent_wallet_address;
  const address = predictGatorAddress(accountId);
  await supabase
    .from('accounts')
    .update({ agent_wallet_address: address })
    .eq('id', accountId);
  return address;
}

type EscrowSend =
  | { ok: true; tx: ethers.TransactionResponse }
  | { ok: false; error: string; status: number };

/**
 * Send a held claim's asset from escrow to toAddress: ETH, a listed token or
 * one NFT, each under the escrow's lease (./relayerLock.ts) until the node has
 * it. Checks the network and what escrow holds first. ok: false means nothing
 * was sent, and the caller hands the claim back.
 *
 * Used by the payout (to the recipient) and the cancel (back to the sender).
 */
async function sendFromEscrow(
  held: ClaimRow,
  toAddress: string,
  unavailable: string
): Promise<EscrowSend> {
  const supabase = getSupabase();
  const chain = getWebChain();
  const provider = new ethers.JsonRpcProvider(chain.rpcUrl);
  const escrow = getEscrowWallet(chain, provider);
  const gasBuffer = gasBufferWei();
  const escEth = await provider.getBalance(escrow.address);
  const tokenAddr = held.token_address && ethers.isAddress(String(held.token_address))
    ? ethers.getAddress(String(held.token_address))
    : null;
  const nftId = nftTokenIdOf(held);
  const isNft = nftId != null;
  const native = !isNft && isNativeClaim(held) && !tokenAddr;

  const network = await provider.getNetwork();
  if (Number(network.chainId) !== chain.chainId) {
    return { ok: false, error: 'Network mismatch. Try again shortly.', status: 503 };
  }

  // Gas is paid from escrow ETH, the same balance that holds native claims.
  // Every escrow send needs every other open native claim, its own ETH and the
  // gas buffer covered, so a token or NFT send never burns claim money on gas.
  const ownWei = native ? ethers.parseEther(String(held.amount_eth)) : 0n;
  const owedWei = (await nativeLiabilityExcept(held.id)) + ownWei;
  if (escEth < owedWei + gasBuffer) {
    await alertEscrowGasLow(escrow.address, escEth, owedWei, gasBuffer);
    return { ok: false, error: unavailable, status: 503 };
  }

  let tx: ethers.TransactionResponse;
  if (isNft) {
    if (!tokenAddr) {
      return {
        ok: false,
        error: `This ${claimAssetSymbol(held)} claim has no collection on record.`,
        status: 400,
      };
    }
    const nft = new ethers.Contract(tokenAddr, ERC721_ABI, escrow);
    try {
      const owner = await nft.ownerOf(nftId);
      if (ethers.getAddress(String(owner)) !== ethers.getAddress(escrow.address)) {
        return {
          ok: false,
          error: unavailable,
          status: 503,
        };
      }
    } catch {
      return {
        ok: false,
        error: unavailable,
        status: 503,
      };
    }
    // Under the escrow's lease (./relayerLock.ts) until the node has it, so a
    // send from a bot at the same moment never takes the same nonce.
    tx = await withRelayerLock({ supabase, relayer: escrow.address }, () => nft.transferFrom(escrow.address, toAddress, nftId));
  } else if (native) {
    const amountWei = ethers.parseEther(String(held.amount_eth));
    if (amountWei <= 0n) {
      return { ok: false, error: 'Invalid claim amount.', status: 400 };
    }
    tx = await withRelayerLock({ supabase, relayer: escrow.address }, () =>
      escrow.sendTransaction({
        to: toAddress,
        value: amountWei,
      })
    );
  } else {
    if (!tokenAddr) {
      return {
        ok: false,
        error: `This ${claimAssetSymbol(held)} claim has no token on record.`,
        status: 400,
      };
    }
    const erc20 = new ethers.Contract(tokenAddr, ERC20_ABI, escrow);
    const decimals = Number(await erc20.decimals());
    const amountTok = ethers.parseUnits(String(held.amount_eth), decimals);
    if (amountTok <= 0n) {
      return { ok: false, error: 'Invalid claim amount.', status: 400 };
    }
    const tokBal = await erc20.balanceOf(escrow.address);
    if (tokBal < amountTok) {
      return {
        ok: false,
        error: unavailable,
        status: 503,
      };
    }
    tx = await withRelayerLock({ supabase, relayer: escrow.address }, () => erc20.transfer(toAddress, amountTok));
  }
  return { ok: true, tx };
}

/**
 * Pay out one pending claim to this logged-in account when identity matches.
 */
export async function executeWebClaimPayout(p: {
  claimId: string;
  accountId: string;
}): Promise<PayoutResult> {
  const { claimId, accountId } = p;
  if (!claimId || !accountId) {
    return { ok: false, error: 'Missing claim or account.', status: 400 };
  }

  const supabase = getSupabase();
  const { data: claim, error: cErr } = await supabase
    .from('claims')
    .select('*')
    .eq('id', claimId)
    .maybeSingle();
  if (cErr) throw new Error(cErr.message);
  if (!claim) return { ok: false, error: 'Claim not found.', status: 404 };
  // Every refused attempt is recorded, with a reason code only, never who tried.
  const refused = (reason: string) => recordClaimEvent(supabase, claimId, 'claim_refused', { meta: { reason } });
  if (String(claim.status) !== 'pending') {
    await refused('not_pending');
    return { ok: false, error: `Claim is already ${claim.status}.`, status: 409 };
  }
  // Past its deadline the money is the sender's again, even before the refund runs.
  if (claim.expires_at && Date.parse(String(claim.expires_at)) <= Date.now()) {
    await refused('expired');
    return { ok: false, error: 'This payment expired and is going back to the sender.', status: 410 };
  }

  // Phone claims: ownership is proven only in WhatsApp/Telegram (contact share /
  // channel metadata). Web may show the hold, but payout stays chat-only.
  const isPhoneClaim = !claim.to_channel && Boolean(claim.to_wa_hint);
  if (isPhoneClaim) {
    await refused('phone_on_web');
    return {
      ok: false,
      error:
        'Phone claims can only be received in WhatsApp or Telegram after that number is proven on that chat. Open the bot and send: flizy claim',
      status: 403,
    };
  }

  const keys = await claimKeysForAccount(accountId);
  if (!claimMatchesAccountKeys(claim as ClaimRow, keys)) {
    await refused('not_recipient');
    return { ok: false, error: matchErrorForClaim(claim as ClaimRow, keys), status: 403 };
  }

  // Race lock
  const { data: held, error: hErr } = await supabase
    .from('claims')
    .update({ status: 'processing' })
    .eq('id', claimId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (hErr) throw new Error(hErr.message);
  if (!held) {
    await refused('in_progress');
    return { ok: false, error: 'That claim is already being processed.', status: 409 };
  }

  let submitted = false;
  const release = () => supabase.from('claims').update({ status: 'pending' }).eq('id', claimId).eq('status', 'processing');

  try {
    const toAddress = await ensureAgentAddress(accountId);
    // Touch derivation so secret is validated even if we only send TO the address
    void deriveAgentPrivateKey(accountId);

    const sent = await sendFromEscrow(held as ClaimRow, toAddress, 'Payout temporarily unavailable. Try again later.');
    if (!sent.ok) {
      await release();
      return { ok: false, error: sent.error, status: sent.status };
    }
    const tx = sent.tx;
    submitted = true;

    const receipt = await tx.wait(1);
    if (!receipt || receipt.status !== 1) {
      await release();
      return { ok: false, error: 'Payout transaction failed.', status: 502 };
    }

    const { data: updated, error: uErr } = await supabase
      .from('claims')
      .update({
        status: 'claimed',
        to_account_id: accountId,
        claimed_at: new Date().toISOString(),
        claim_tx_hash: tx.hash,
        tx_hash: tx.hash,
      })
      .eq('id', claimId)
      .eq('status', 'processing')
      .select('*')
      .single();
    if (uErr) throw new Error(uErr.message);
    await recordClaimEvent(supabase, claimId, 'claimed');

    try {
      const { maybeMarkFirstTx } = await import('./invite.ts');
      await maybeMarkFirstTx(supabase, {
        accountId,
        kind: 'claim_payout',
        amount: updated.amount_eth,
        ok: true,
        counterpartyAccountId: updated.from_account_id || null,
      });
    } catch (hookErr) {
      console.warn(
        '[invite] first tx hook:',
        hookErr instanceof Error ? hookErr.message : hookErr
      );
    }

    const explorerUrl = `${getWebChain().explorerBaseUrl}/tx/${tx.hash}`;
    const byLabel = await claimerLabel(accountId);
    const viaLine = claimViaLine(updated as ClaimRow);
    if (updated.from_account_id) {
      await notifySenderClaimed(
        updated.from_account_id,
        formatClaimClaimedNotice({
          amountEth: updated.amount_eth,
          asset: updated.asset,
          nftTokenId: updated.nft_token_id,
          byLabel,
          viaLine,
          explorerUrl,
        })
      );
    }
    if (!updated.nft_token_id && updated.from_account_id !== accountId) {
      await saveIncomingPayment(supabase, {
        accountId,
        txHash: tx.hash,
        amount: String(updated.amount_eth ?? ''),
        asset: String(updated.asset || 'ETH'),
        fromLabel: 'a held claim',
      });
    }

    return {
      ok: true,
      claim: updated as ClaimRow,
      claimTxHash: tx.hash,
      explorerUrl,
    };
  } catch (err) {
    console.error('[claimPayout]', err instanceof Error ? err.message : err);
    if (!submitted) {
      try {
        await supabase
          .from('claims')
          .update({ status: 'pending' })
          .eq('id', claimId)
          .eq('status', 'processing');
      } catch {
        /* preserve processing if release fails */
      }
      return {
        ok: false,
        error: 'Claim failed. Try again shortly.',
        status: 500,
      };
    }
    return {
      ok: false,
      error: 'Payout may be in flight. Check your balance before retrying.',
      status: 500,
    };
  }
}

export type RefundResult =
  | { ok: true; refundTxHash: string; explorerUrl: string }
  | { ok: false; error: string; status: number };

/**
 * Cancel a pending claim from the site and send its money back to the sender,
 * as chat's cancel does (lib/engine/executeClaim.js executeClaimRefund): only
 * the account that sent it, only while it is pending, locked first so the
 * recipient cannot claim it at the same moment.
 */
export async function executeWebClaimRefund(p: { claimId: string; accountId: string }): Promise<RefundResult> {
  const { claimId, accountId } = p;
  if (!claimId || !accountId) return { ok: false, error: 'Missing claim or account.', status: 400 };

  const supabase = getSupabase();
  const { data: claim, error: cErr } = await supabase.from('claims').select('*').eq('id', claimId).maybeSingle();
  if (cErr) throw new Error(cErr.message);
  // Someone else's claim reads the same as no claim.
  if (!claim || claim.from_account_id !== accountId) return { ok: false, error: 'Claim not found.', status: 404 };
  if (String(claim.status) !== 'pending') {
    return { ok: false, error: `Claim is already ${claim.status}.`, status: 409 };
  }

  const { data: held, error: hErr } = await supabase
    .from('claims')
    .update({ status: 'processing' })
    .eq('id', claimId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (hErr) throw new Error(hErr.message);
  if (!held) return { ok: false, error: 'That claim is already being processed.', status: 409 };

  const release = () => supabase.from('claims').update({ status: 'pending' }).eq('id', claimId).eq('status', 'processing');
  let submitted = false;
  try {
    const toAddress = await ensureAgentAddress(accountId);
    const sent = await sendFromEscrow(held as ClaimRow, toAddress, 'Escrow cannot refund right now. Try again later.');
    if (!sent.ok) {
      await release();
      return { ok: false, error: sent.error, status: sent.status };
    }
    const tx = sent.tx;
    submitted = true;

    const receipt = await tx.wait(1);
    if (!receipt || receipt.status !== 1) {
      await release();
      return { ok: false, error: 'Refund transaction failed.', status: 502 };
    }

    const { data: updated, error: uErr } = await supabase
      .from('claims')
      .update({ status: 'cancelled', refund_tx_hash: tx.hash, tx_hash: tx.hash })
      .eq('id', claimId)
      .eq('status', 'processing')
      .select('*')
      .single();
    if (uErr) throw new Error(uErr.message);

    // Same events as a cancel in chat (lib/claims.js cancelClaim).
    const expired = Boolean(updated.expires_at) && Date.parse(String(updated.expires_at)) <= Date.now();
    await recordClaimEvent(supabase, claimId, expired ? 'expired' : 'cancelled');
    await recordClaimEvent(supabase, claimId, 'refunded');

    const explorerUrl = `${getWebChain().explorerBaseUrl}/tx/${tx.hash}`;
    // Cancelled on the site, so the chats hear it too.
    await notifyAllChannels(
      accountId,
      [
        'Claim cancelled on the site.',
        `${formatClaimAmount({ amount_eth: updated.amount_eth, asset: updated.asset, nft_token_id: updated.nft_token_id })} is back in your Flizy wallet.`,
        explorerUrl,
      ].join('\n')
    );
    return { ok: true, refundTxHash: tx.hash, explorerUrl };
  } catch (err) {
    console.error('[claimRefund]', err instanceof Error ? err.message : err);
    if (!submitted) {
      try {
        await release();
      } catch {
        /* preserve processing if release fails */
      }
      return { ok: false, error: 'Refund failed. Try again shortly.', status: 500 };
    }
    // Sent and not confirmed: the claim stays locked, so it cannot also be paid out.
    console.error(`[claimRefund] ${claimId} left in processing after a submitted refund. Check escrow on-chain before releasing it.`);
    return { ok: false, error: 'Refund was sent but could not be confirmed. Check your balance before retrying.', status: 500 };
  }
}

export async function getClaimById(claimId: string): Promise<ClaimRow | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase.from('claims').select('*').eq('id', claimId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as ClaimRow) || null;
}

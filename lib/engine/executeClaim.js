/**
 * Claim escrow execution via dedicated escrow wallet (not ops gas key).
 * Hold: sender agent → escrow
 * Refund (cancel): escrow → sender agent
 * Payout (after WA link): escrow → recipient agent
 *
 * Invariant: escrow balance >= sum(pending claim amounts) [+ gas buffer for next payout].
 *
 * Flizy Pay API claims use the same functions with two options. A hold may
 * take `permission: { send, ownerKey: false }` (./allowance.js), so it moves
 * only through the platform's allowance. A refund may take `onBroadcast`, so
 * its hash is stored before the broadcast and an unknown outcome can be
 * settled from its receipt. Chat passes neither option.
 *
 * Every send from the escrow key holds the relayer lock for the escrow
 * address (lib/custody/relayerLock.js) until the node has it: chat payouts and
 * refunds here, API refunds, and the site's claim route (web/lib/claimPayout.ts)
 * share the key across processes, and two sends must never take one nonce.
 */

const { ethers } = require('ethers');
const { config } = require('../config');
const {
  createClaim,
  beginClaimProcessing,
  releaseClaimProcessing,
  cancelClaim,
  markClaimed,
  getClaimById,
} = require('../claims');
const { normalizePhoneNumber, isPlausiblePhone, claimMatchKeys } = require('../phone');
const {
  phoneRecipient,
  recipientFromRow,
  recipientKeys,
  claimMatchesRecipient,
  channelLabel,
} = require('../claimRecipient');
const { listIdentitiesForAccount } = require('../identity');
const { listClaimableEmailsForAccount } = require('../accountEmails');
const { ensureAgentWallet, getAgentSigner } = require('../agentWallet');
const { SOCIAL_SEND_REFUSAL } = require('../dex');
const {
  executeGatorCall,
  pointerIsGator,
  gatorGasReserveWei,
  outcomeUnknown,
  gatorErrorCopy,
  classifyBroadcastError,
} = require('../gatorExecute');
const attempts = require('../claimHoldAttempts');
const { predictGatorAddress } = require('../gatorAccount');
const { getSupabase } = require('../supabase');
const { recordClaimEvent } = require('../claimEvents');
const { assertSpendable } = require('../reserves');
const { normalizeSendAsset } = require('../commands/parse');
const { symbolLabel } = require('../listedTokens');
const { getEscrowWallet, assertEscrowSolvent, escrowCanSend, alertEscrowGasLow } = require('../escrowWallet');
const { publicErrorMessage } = require('../sanitize');
const { explorerTxUrl } = require('../chains');
const { isNativeClaim, claimAssetSymbol, nftTokenIdOf, formatClaimAmount } = require('../claimAmount');
const { ERC721_ABI } = require('../listedNfts');
const { FUND_REASON, fundingWallText, notHeldText } = require('./fundingWall');
const { ALLOWANCE_REASON, ALLOWANCE_REFUSAL, allowanceOnly } = require('./allowance');
const { symbolForToken, trySendWithPermission } = require('../custody/redeem');
const { ASSETS: PERMISSION_ASSETS } = require('../custody/delegations');
const { withRelayerLock } = require('../custody/relayerLock');
const { announcer } = require('./announce');
const { openFee } = require('../feeQuote');
const { settleSourceFee, waiveSourceFee } = require('./sendFee');

const ERC20_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

function resolveEscrow(provider, escrowWallet) {
  return escrowWallet || getEscrowWallet(provider);
}

function claimTokenAddress(rowOrArgs) {
  const raw = rowOrArgs && (rowOrArgs.token_address || rowOrArgs.tokenAddress);
  return raw && ethers.isAddress(raw) ? ethers.getAddress(raw) : null;
}

/**
 * @param {import('ethers').Contract} token
 * @param {string|number} human
 */
async function parseTokenUnits(token, human) {
  const decimals = Number(await token.decimals());
  const amount = ethers.parseUnits(String(human), decimals);
  return { decimals, amount };
}

/**
 * A chat hold over a secured account's daily passkey limit. A hold cannot wait
 * for a passkey approval (the claim is written once the hold lands), so it is
 * refused, as payments for requests and pots are.
 */
function overCapHoldCopy(symbol, available, decimals) {
  const label = symbolLabel(symbol);
  const left = ethers.formatUnits(available, decimals);
  const cap = ethers.formatUnits(PERMISSION_ASSETS[symbol].periodAmount, decimals);
  return (
    `This is more than your passkey allows today (${left} ${label} left of ${cap} ${label}), so it was not sent. ` +
    `Payments to someone not on Flizy yet cannot wait for a passkey approval. Send ${left} ${label} or less.`
  );
}

/**
 * Escrow amount from sender agent wallet into claim escrow, then create pending claim.
 *
 * A chat hold from a secured account goes through its daily permission, as a
 * plain chat send does, so the passkey limit counts it. Over what is left
 * today, nothing is sent. onSending, when given, is said once, just before the
 * hold can move money: never for a hold that a check refuses.
 */
async function executeClaimHold({
  fromAccountId,
  fromWaSender,
  toWaHint,
  recipient,
  amountEth,
  asset,
  tokenAddress,
  nftTokenId,
  provider,
  chain,
  escrowWallet,
  permission,
  expiresAt = null,
  apiTransactionId = null,
  onSending,
  fee = null,
}) {
  const announce = announcer(onSending);
  // The Flizy fee the person confirmed (lib/engine/sendFee.js planFee): paid to
  // the treasury in the same transaction as the hold, and kept if the claim is
  // later cancelled or expires. Its ledger source is the hold attempt.
  const feeUnits = fee ? fee.units : 0n;
  const holdFee = { open: false };
  const waiveHoldFee = async (reason) => {
    if (holdFee.open) await waiveSourceFee({ sourceKind: 'claim', sourceId: attemptId, supabase: getSupabase(), reason });
  };
  const symbol = claimAssetSymbol({ asset: asset || 'ETH' });
  const token = claimTokenAddress({ tokenAddress, asset: symbol });
  const nftId = nftTokenIdOf({ nftTokenId, nft_token_id: nftTokenId });
  const isNft = nftId != null;
  const native = !isNft && !token && symbol === 'ETH';

  // Resolved here, above the chain call, on purpose. createClaim validates the
  // recipient too, but it only runs after the escrow transfer has confirmed, so
  // a bad recipient there would strand real funds in escrow with no claim row
  // pointing at them. Failing now costs nothing.
  let to;
  try {
    to = recipient || phoneRecipient(toWaHint);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const escrow = resolveEscrow(provider, escrowWallet);

  const account = await ensureAgentWallet(fromAccountId);
  const viaGator = pointerIsGator(fromAccountId, account.agent_wallet_address);
  if (fee && (isNft || !viaGator)) {
    // Only a smart-account wallet can make the hold and the fee together.
    return { ok: false, submitted: false, error: 'Could not hold this one, so nothing was sent. Start the payment again.' };
  }
  // An allowance moves ETH, FLZ and tUSD from a smart-account wallet only.
  if (allowanceOnly(permission) && (isNft || !viaGator)) {
    return { ok: false, submitted: false, reason: ALLOWANCE_REASON, error: ALLOWANCE_REFUSAL };
  }
  const agent = getAgentSigner(fromAccountId, provider);
  const walletAddr = viaGator ? predictGatorAddress(fromAccountId) : agent.address;
  // No paymaster: the gator funds EntryPoint's prefund itself.
  const gasBuffer = viaGator
    ? await gatorGasReserveWei(provider, walletAddr)
    : ethers.parseEther(config.gasBufferEth);
  const ethBal = await provider.getBalance(walletAddr);

  let amountWei = 0n;
  let amountTok = 0n;
  let claimTokenDecimals = 18;
  let erc20 = null;
  let nft = null;
  if (isNft) {
    if (!token) {
      return { ok: false, error: `Unknown collection ${symbol}.` };
    }
    const nftGasFence = await assertSpendable(getSupabase(), fromAccountId, {
      asset: 'ETH',
      holding: ethBal,
      amount: 0n,
      gas: gasBuffer,
      decimals: 18,
      label: 'ETH',
    });
    if (!nftGasFence.ok) return { ok: false, error: nftGasFence.message };
    if (ethBal < gasBuffer) {
      return {
        ok: false,
        reason: FUND_REASON,
        error: fundingWallText({ kind: 'gas', address: walletAddr }),
      };
    }
    nft = new ethers.Contract(token, ERC721_ABI, viaGator ? provider : agent);
    try {
      const owner = await nft.ownerOf(nftId);
      if (ethers.getAddress(owner) !== ethers.getAddress(walletAddr)) {
        return {
          ok: false,
          error: notHeldText({
            line: formatClaimAmount({ asset: symbol, nft_token_id: nftId }),
            address: walletAddr,
          }),
        };
      }
    } catch {
      return {
        ok: false,
        error: `${formatClaimAmount({ asset: symbol, nft_token_id: nftId })} does not exist.`,
      };
    }
  } else if (native) {
    try {
      amountWei = ethers.parseEther(String(amountEth));
    } catch {
      return { ok: false, error: 'Invalid amount.' };
    }
    if (amountWei <= 0n) {
      return { ok: false, error: 'Amount must be greater than 0.' };
    }
    const nativeFence = await assertSpendable(getSupabase(), fromAccountId, {
      asset: 'ETH',
      holding: ethBal,
      amount: amountWei + feeUnits,
      gas: gasBuffer,
      decimals: 18,
      label: 'ETH',
    });
    if (!nativeFence.ok) return { ok: false, error: nativeFence.message };
    if (ethBal < amountWei + feeUnits + gasBuffer) {
      return {
        ok: false,
        reason: FUND_REASON,
        error: fundingWallText({ kind: 'native', address: walletAddr }),
      };
    }
  } else {
    if (!token) {
      return { ok: false, error: SOCIAL_SEND_REFUSAL };
    }
    erc20 = new ethers.Contract(token, ERC20_ABI, viaGator ? provider : agent);
    try {
      ({ amount: amountTok, decimals: claimTokenDecimals } = await parseTokenUnits(erc20, amountEth));
    } catch {
      return { ok: false, error: 'Invalid token amount.' };
    }
    if (amountTok <= 0n) {
      return { ok: false, error: 'Amount must be greater than 0.' };
    }
    const claimGasFence = await assertSpendable(getSupabase(), fromAccountId, {
      asset: 'ETH',
      holding: ethBal,
      amount: 0n,
      gas: gasBuffer,
      decimals: 18,
      label: 'ETH',
    });
    if (!claimGasFence.ok) return { ok: false, error: claimGasFence.message };
    if (ethBal < gasBuffer) {
      return {
        ok: false,
        reason: FUND_REASON,
        error: fundingWallText({ kind: 'gas', address: walletAddr }),
      };
    }
    const tokBal = await erc20.balanceOf(walletAddr);
    const tokenFence = await assertSpendable(getSupabase(), fromAccountId, {
      asset: normalizeSendAsset(symbol),
      holding: tokBal,
      amount: amountTok + feeUnits,
      gas: 0n,
      decimals: claimTokenDecimals,
      label: symbolLabel(normalizeSendAsset(symbol)),
    });
    if (!tokenFence.ok) return { ok: false, error: tokenFence.message };
    if (tokBal < amountTok + feeUnits) {
      return {
        ok: false,
        reason: FUND_REASON,
        error: fundingWallText({ kind: 'token', asset: symbol, address: walletAddr }),
      };
    }
  }

  // Gator path only: the hold's intent, then its hash at broadcast, so an
  // unknown outcome can still become a claim (lib/claimHoldAttempts.js).
  let attemptId = null;
  let holdLanded = false;

  try {
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== chain.chainId) {
      throw new Error(`Wrong chain id ${network.chainId}, expected ${chain.chainId}`);
    }

    let txHash;
    let receipt;
    if (viaGator) {
      let target;
      let value = 0n;
      let data = '0x';
      if (isNft) {
        target = token;
        data = nft.interface.encodeFunctionData('transferFrom', [
          walletAddr,
          escrow.address,
          nftId,
        ]);
      } else if (native) {
        target = escrow.address;
        value = amountWei;
      } else {
        target = token;
        data = erc20.interface.encodeFunctionData('transfer', [escrow.address, amountTok]);
      }
      attemptId = await attempts.openAttempt({
        fromAccountId,
        chainId: chain.chainId,
        amountEth: isNft ? '1' : amountEth,
        asset: symbol,
        tokenAddress: native ? null : token,
        nftTokenId: isNft ? nftId : null,
        claimArgs: {
          fromWaSender: fromWaSender || null,
          recipient: to,
          ...(apiTransactionId ? { apiTransactionId, expiresAt } : {}),
        },
      });
      if (fee) {
        // The fee on record as pending before anything can move; with no record, nothing is sent.
        try {
          await openFee({ supabase: getSupabase(), sourceKind: 'claim', sourceId: attemptId, accountId: fromAccountId, quote: fee.quote });
          holdFee.open = true;
        } catch (err) {
          console.error('executeClaimHold: fee not recorded, nothing sent:', publicErrorMessage(err));
          await attempts.markRefused(attemptId, 'fee not recorded');
          return { ok: false, submitted: false, error: 'Could not record the fee, so nothing was sent. Try again shortly.' };
        }
      }
      const onBroadcast = (hash) => attempts.markSubmitted(attemptId, hash);
      let sent;
      if (allowanceOnly(permission)) {
        const allowanceSymbol = native ? 'ETH' : symbolForToken(token);
        sent = allowanceSymbol
          ? await permission.send({
              supabase: getSupabase(),
              provider,
              accountId: fromAccountId,
              wallet: walletAddr,
              symbol: allowanceSymbol,
              amount: native ? amountWei : amountTok,
              to: escrow.address,
              // An API payout's fee (lib/api/payoutFee.js), in the same redeem.
              fee: fee ? { to: fee.treasury, amount: feeUnits } : undefined,
              onBroadcast,
            })
          : null;
        if (!sent || sent.route !== 'permission') {
          // Nothing reached the chain. Refused before a hash was stored, or
          // failed after one was stored for a broadcast the node refused.
          if (!(await attempts.markRefused(attemptId, 'outside the payout allowance'))) {
            await attempts.markFailed(attemptId, 'outside the payout allowance');
          }
          await waiveHoldFee('outside the payout allowance');
          return { ok: false, submitted: false, reason: ALLOWANCE_REASON, error: ALLOWANCE_REFUSAL };
        }
        // The API relayer paid the gas.
        holdFee.path = 'relayer';
      } else {
        // The daily permission first; null means nothing went that way and
        // the owner key below is safe. NFTs and other tokens have no permission.
        const capSymbol = isNft ? null : native ? 'ETH' : symbolForToken(token);
        const viaPermission = capSymbol
          ? await trySendWithPermission({
              supabase: getSupabase(),
              provider,
              accountId: fromAccountId,
              wallet: walletAddr,
              symbol: capSymbol,
              amount: native ? amountWei : amountTok,
              to: escrow.address,
              fee: fee ? { to: fee.treasury, amount: feeUnits } : undefined,
              onBroadcast,
              beforeSend: announce,
            })
          : null;
        if (viaPermission?.route === 'unchecked') {
          await attempts.markRefused(attemptId, 'passkey limit unreadable');
          await waiveHoldFee('passkey limit unreadable');
          return { ok: false, submitted: false, error: 'Could not check your passkey limit right now, so it was not sent. Try again shortly.' };
        }
        if (viaPermission?.route === 'over_cap') {
          await attempts.markRefused(attemptId, 'over the daily passkey limit');
          await waiveHoldFee('over the daily passkey limit');
          return {
            ok: false,
            submitted: false,
            error: overCapHoldCopy(capSymbol, viaPermission.available, native ? 18 : claimTokenDecimals),
          };
        }
        if (!viaPermission) await announce();
        // With a fee, the hold and the fee are one all-or-nothing UserOp.
        const feeCall = !fee
          ? null
          : native
            ? { target: fee.treasury, value: feeUnits, data: '0x' }
            : { target: token, value: 0n, data: erc20.interface.encodeFunctionData('transfer', [fee.treasury, feeUnits]) };
        sent =
          viaPermission ||
          (await executeGatorCall({
            accountId: fromAccountId,
            provider,
            chainId: chain.chainId,
            ...(feeCall ? { calls: [{ target, value, data }, feeCall] } : { target, value, data }),
            onBroadcast,
          }));
        holdFee.path = viaPermission ? 'relayer' : 'wallet';
      }
      txHash = sent.txHash;
      receipt = sent.receipt;
    } else {
      if (allowanceOnly(permission)) {
        return { ok: false, submitted: false, reason: ALLOWANCE_REASON, error: ALLOWANCE_REFUSAL };
      }
      await announce();
      const tx = isNft
        ? await nft.transferFrom(agent.address, escrow.address, nftId)
        : native
          ? await agent.sendTransaction({
              to: escrow.address,
              value: amountWei,
            })
          : await erc20.transfer(escrow.address, amountTok);
      txHash = tx.hash;
      receipt = await tx.wait(1);
    }
    if (!receipt || receipt.status !== 1) {
      await waiveHoldFee('reverted');
      return { ok: false, error: 'Escrow transaction failed on-chain.' };
    }
    // In escrow from here. If the claim row cannot be written below, the
    // attempt stays 'submitted' and the reconciler writes it from the receipt.
    holdLanded = true;
    if (holdFee.open) {
      await settleSourceFee({ sourceKind: 'claim', sourceId: attemptId, txHash, receipt, path: holdFee.path, gator: walletAddr, supabase: getSupabase() });
    }

    const { claim, claimUrl } = await createClaim({
      fromAccountId,
      fromWaSender,
      recipient: to,
      amountEth: isNft ? '1' : amountEth,
      asset: symbol,
      tokenAddress: native ? null : token,
      nftTokenId: isNft ? nftId : null,
      chainId: chain.chainId,
      holdTxHash: txHash,
      expiresAt,
      apiTransactionId,
    });
    if (attemptId) await attempts.markHeld(attemptId, claim.id);

    // Post-hold solvency: native ETH liability only. Token holds are a
    // separate ERC-20 balance on the same escrow address.
    const health = await assertEscrowSolvent(provider, { minBlock: receipt.blockNumber });
    if (!health.ok) {
      console.error(
        `[escrow] INSOLVENT after hold: balance=${health.balanceEth} liability=${health.liabilityEth}`
      );
    } else {
      console.log(
        `[escrow] hold ok asset=${symbol} liabilityEth=${health.liabilityEth} balance=${health.balanceEth} n=${health.pendingCount}`
      );
    }
    // Short of gas for the next payout or refund: tell admins now, not when
    // someone's refund is refused. The hold has landed, so nothing here may
    // turn it into a failure.
    if (health.strictOk === false) {
      try {
        await alertEscrowGasLow({
          escrowAddress: health.escrowAddress,
          balanceWei: ethers.parseEther(health.balanceEth),
          owedWei: ethers.parseEther(health.liabilityEth),
          gasBufferWei: ethers.parseEther(String(config.gasBufferEth)),
        });
      } catch (alertErr) {
        console.error('[escrow] gas alert after hold:', publicErrorMessage(alertErr));
      }
    }

    return {
      ok: true,
      claim,
      claimUrl,
      holdTxHash: txHash,
      explorerUrl: explorerTxUrl(chain, txHash),
      escrowAddress: escrow.address,
    };
  } catch (err) {
    console.error('executeClaimHold:', publicErrorMessage(err));
    const unknown = holdLanded || outcomeUnknown(err);
    if (!unknown) await waiveHoldFee('not sent');
    if (attemptId && !unknown) {
      try {
        // A tx hash means it was mined and nothing moved; none means it was
        // never broadcast.
        if (err && err.txHash) await attempts.markFailed(attemptId, err.code || 'reverted');
        else await attempts.markRefused(attemptId, (err && err.code) || publicErrorMessage(err));
      } catch (markErr) {
        console.error('claim hold attempt update:', publicErrorMessage(markErr));
      }
    }
    if (unknown) {
      // Never 'nothing was sent': the attempt stays 'submitted' for the
      // reconciler, which writes the claim and tells both sides.
      return {
        ok: false,
        submitted: true,
        error: 'Sent, and still confirming. The claim is created and the recipient told once it confirms.',
      };
    }
    return {
      ok: false,
      submitted: false,
      error: gatorErrorCopy(err) || 'Could not hold funds for claim. Try again shortly.',
    };
  }
}

/** How long a recorded refund waits for its receipt before it is left to the receipt check. */
const REFUND_RECEIPT_MS = 90 * 1000;

/**
 * The escrow signs, the hash goes to onBroadcast, then the transaction is
 * broadcast, all under the relayer lock for the escrow address so two such
 * sends never pick the same nonce. The same shape as sendWithPermission: a
 * broadcast the node refuses throws (nothing was sent); one that did not
 * answer is treated as sent, and its receipt decides.
 */
async function sendRecorded(supabase, escrow, request, onBroadcast) {
  return withRelayerLock({ supabase, relayer: escrow.address }, async () => {
    const populated = await escrow.populateTransaction(request);
    const signed = await escrow.signTransaction(populated);
    const hash = ethers.keccak256(signed);
    await onBroadcast(hash);
    try {
      await escrow.provider.broadcastTransaction(signed);
    } catch (err) {
      if (classifyBroadcastError(err) === 'rejected') throw err;
      // 'accepted' (the node already had it) or 'unknown': it may be on its way.
    }
    return { hash, wait: (n) => escrow.provider.waitForTransaction(hash, n, REFUND_RECEIPT_MS) };
  });
}

/**
 * Refund one pending claim to sender from escrow.
 *
 * onBroadcast, optional (API claims, and chat claims refunded at their
 * deadline by lib/claimExpiry.js): the refund's hash is handed over before
 * the broadcast. A refund the sender asks for in chat does not pass it.
 *
 * Every answer from the broadcast on says what happened to the money, so a
 * caller that stored the hash knows whether it may send again:
 *   outcome 'moved'     the refund is confirmed (even if the claim row was not updated)
 *   outcome 'reverted'  mined and reverted: nothing moved
 *   outcome 'not_sent'  nothing reached the chain
 *   outcome 'unknown'   it may still confirm: never send it again, check the receipt
 */
async function executeClaimRefund({ claimId, fromAccountId, provider, chain, escrowWallet, onBroadcast, held: heldByCaller = false }) {
  const claim = await getClaimById(claimId);
  if (!claim) return { ok: false, error: 'Claim not found.' };
  if (claim.from_account_id !== fromAccountId) {
    return { ok: false, error: 'That claim is not yours.' };
  }
  // A caller that already holds the claim (an API refund) passes held: the
  // claim must be 'processing', and stays so on any failure, so the recipient
  // cannot claim it while its payout reads as refunding.
  if (claim.status !== (heldByCaller ? 'processing' : 'pending')) {
    return { ok: false, error: `Claim is already ${claim.status}.` };
  }
  const release = heldByCaller ? async () => {} : () => releaseClaimProcessing(claimId);

  const account = await ensureAgentWallet(fromAccountId);
  const toWallet = account.agent_wallet_address;
  const escrow = resolveEscrow(provider, escrowWallet);
  // Held until the node has the transaction; the receipt is waited for after.
  const escrowSend = (send) => withRelayerLock({ supabase: getSupabase(), relayer: escrow.address }, send);
  const token = claimTokenAddress(claim);
  const nftId = nftTokenIdOf(claim);
  const isNft = nftId != null;
  const native = !isNft && isNativeClaim(claim) && !token;
  const symbol = claimAssetSymbol(claim);

  // Same guard as payout, and it also settles the cross race: a sender
  // cancelling while the recipient claims can no longer have escrow pay both.
  const held = heldByCaller || (await beginClaimProcessing(claimId));
  if (!held) {
    return { ok: false, error: 'That claim is already being processed.' };
  }

  let submitted = false;

  try {
    // Gas is paid from escrow ETH: never from ETH other claims are owed.
    const room = await escrowCanSend(provider, escrow.address, {
      claimId,
      amountWei: native ? ethers.parseEther(String(claim.amount_eth)) : 0n,
    });
    if (!room.ok) {
      await release();
      return {
        ok: false,
        error: room.holdShort
          ? 'Escrow cannot refund right now (insufficient hold balance). Try later.'
          : 'Escrow cannot refund right now (insufficient gas). Try later.',
      };
    }
    let tx;

    if (isNft) {
      if (!token) {
        await release();
        return { ok: false, error: `This ${symbol} claim has no collection on record.` };
      }
      const nft = new ethers.Contract(token, ERC721_ABI, escrow);
      try {
        const owner = await nft.ownerOf(nftId);
        if (ethers.getAddress(owner) !== ethers.getAddress(escrow.address)) {
          await release();
          return {
            ok: false,
            error: 'Escrow cannot refund right now (NFT not in hold). Try later.',
          };
        }
      } catch {
        await release();
        return {
          ok: false,
          error: 'Escrow cannot refund right now (NFT not in hold). Try later.',
        };
      }
      tx = await escrowSend(() => nft.transferFrom(escrow.address, toWallet, nftId));
    } else if (native) {
      const amountWei = ethers.parseEther(String(claim.amount_eth));
      tx = onBroadcast
        ? await sendRecorded(getSupabase(), escrow, { to: toWallet, value: amountWei }, onBroadcast)
        : await escrowSend(() =>
            escrow.sendTransaction({
              to: toWallet,
              value: amountWei,
            })
          );
    } else {
      if (!token) {
        await release();
        return { ok: false, error: `This ${symbol} claim has no token on record.` };
      }
      const erc20 = new ethers.Contract(token, ERC20_ABI, escrow);
      const { amount: amountTok } = await parseTokenUnits(erc20, claim.amount_eth);
      const tokBal = await erc20.balanceOf(escrow.address);
      if (tokBal < amountTok) {
        await release();
        return {
          ok: false,
          error: 'Escrow cannot refund right now (insufficient hold balance). Try later.',
        };
      }
      tx = onBroadcast
        ? await sendRecorded(getSupabase(), escrow, { to: token, data: erc20.interface.encodeFunctionData('transfer', [toWallet, amountTok]) }, onBroadcast)
        : await escrowSend(() => erc20.transfer(toWallet, amountTok));
    }
    submitted = true;

    const receipt = await tx.wait(1);
    if (!receipt || receipt.status !== 1) {
      await release();
      return { ok: false, outcome: 'reverted', error: 'Refund transaction failed.' };
    }

    const cancelled = await cancelClaim(claimId, fromAccountId, tx.hash);
    if (!cancelled.ok) {
      return {
        ok: false,
        outcome: 'moved',
        error: 'Refund sent but claim status update failed. Save this tx: ' + tx.hash,
        refundTxHash: tx.hash,
      };
    }

    return {
      ok: true,
      outcome: 'moved',
      claim: cancelled.claim,
      refundTxHash: tx.hash,
      explorerUrl: explorerTxUrl(chain, tx.hash),
    };
  } catch (err) {
    console.error('executeClaimRefund:', publicErrorMessage(err));
    if (!submitted) {
      try {
        await release();
      } catch (releaseErr) {
        console.error('executeClaimRefund release:', publicErrorMessage(releaseErr));
      }
      return { ok: false, outcome: 'not_sent', error: 'Refund failed. Try again shortly.' };
    }
    console.error(
      `[claim] ${claimId} left in processing after a submitted refund. Check escrow ${escrow.address} on-chain before releasing it.`
    );
    return {
      ok: false,
      outcome: 'unknown',
      error: 'Refund was sent but could not be confirmed. Check your balance before retrying.',
    };
  }
}

/**
 * Payout pending claim to recipient.
 *
 * A phone claim matches on the recipient's phone, never on a LID. A platform
 * claim matches on the immutable platform user id, never on a handle. An email
 * claim matches registration or verified secondary emails on the account.
 * There is no fallback between modes: a claim is paid to the identity it names
 * or to nobody.
 *
 * @param {string} [toWaPhone]  normalized phone from identity / WA context (preferred)
 * @param {string} [toWaSender]  LID or legacy sender id (fallback only if no phone)
 */
async function executeClaimPayout({
  claimId,
  toAccountId,
  toWaSender,
  toWaPhone,
  provider,
  chain,
  escrowWallet,
}) {
  const claim = await getClaimById(claimId);
  if (!claim) return { ok: false, error: 'Claim not found.' };
  if (claim.status !== 'pending') {
    return { ok: false, error: `Claim is already ${claim.status}.` };
  }
  // Past its deadline the money is the sender's again, even before the
  // refund runs (lib/claimExpiry.js, lib/api/payoutWorker.js).
  if (claim.expires_at && Date.parse(claim.expires_at) <= Date.now()) {
    await recordClaimEvent(getSupabase(), claimId, 'claim_refused', { meta: { reason: 'expired' } });
    return { ok: false, error: 'This payment expired and is going back to the sender.' };
  }

  const recipient = recipientFromRow(claim);
  if (!recipient) {
    return { ok: false, error: 'This claim has no recipient on record.' };
  }

  // Platform / email ownership is read from the database, not taken from the caller.
  // The only proof this account holds that identity is a channel_identities row
  // or accounts.email / verified account_emails, so that is what is consulted.
  let identities = [];
  let emails = [];
  if (recipient.kind === 'platform' || recipient.kind === 'email') {
    try {
      if (recipient.kind === 'platform') {
        identities = await listIdentitiesForAccount(toAccountId);
      }
      if (recipient.kind === 'email') {
        emails = await listClaimableEmailsForAccount(toAccountId);
      }
    } catch (err) {
      console.error('executeClaimPayout identities:', publicErrorMessage(err));
      return {
        ok: false,
        error: 'Could not verify your identity for this claim. Try again shortly.',
      };
    }
  }

  const keys = recipientKeys({
    phones: claimMatchKeys({ waSenderId: toWaSender, waPhone: toWaPhone }),
    identities,
    emails,
  });

  if (!claimMatchesRecipient(claim, keys)) {
    if (recipient.kind === 'platform') {
      const where = channelLabel(recipient.channel);
      const hasChannel = keys.identities.some((i) => i.channel === recipient.channel);
      return {
        ok: false,
        error: hasChannel
          ? `This claim is for a different ${where} account.`
          : `This claim is held for a ${where} account. Link ${where} to Flizy to receive it.`,
      };
    }
    if (recipient.kind === 'email') {
      return {
        ok: false,
        error:
          'This claim is for a different email. Log in with the registration email it was sent to, or add and verify that address on Account.',
      };
    }
    const phone = toWaPhone ? normalizePhoneNumber(toWaPhone) : '';
    return {
      ok: false,
      error:
        phone && isPlausiblePhone(phone)
          ? 'This claim is for a different WhatsApp number.'
          : 'Could not verify your phone for this claim. Message the bot again, or re-link WhatsApp.',
    };
  }

  const payAccount = await ensureAgentWallet(toAccountId);
  const toWallet = payAccount.agent_wallet_address;
  const escrow = resolveEscrow(provider, escrowWallet);
  // Held until the node has the transaction; the receipt is waited for after.
  const escrowSend = (send) => withRelayerLock({ supabase: getSupabase(), relayer: escrow.address }, send);
  const token = claimTokenAddress(claim);
  const nftId = nftTokenIdOf(claim);
  const isNft = nftId != null;
  const native = !isNft && isNativeClaim(claim) && !token;
  const symbol = claimAssetSymbol(claim);

  // Take the row before touching the chain. Everything above this line is a
  // cheap rejection that must not lock a claim the caller was never entitled to.
  const held = await beginClaimProcessing(claimId);
  if (!held) {
    return { ok: false, error: 'That claim is already being processed.' };
  }

  // Flips the instant sendTransaction resolves. After that point a rollback to
  // 'pending' would make the claim payable again while the first transfer may
  // still confirm, which is the double send this guard exists to prevent.
  let submitted = false;

  try {
    // Gas is paid from escrow ETH: never from ETH other claims are owed.
    const room = await escrowCanSend(provider, escrow.address, {
      claimId,
      amountWei: native ? ethers.parseEther(String(claim.amount_eth)) : 0n,
    });
    if (!room.ok) {
      await releaseClaimProcessing(claimId);
      return { ok: false, error: 'Payout temporarily unavailable (escrow). Try again later.' };
    }
    let tx;

    if (isNft) {
      if (!token) {
        await releaseClaimProcessing(claimId);
        return { ok: false, error: `This ${symbol} claim has no collection on record.` };
      }
      const nft = new ethers.Contract(token, ERC721_ABI, escrow);
      try {
        const owner = await nft.ownerOf(nftId);
        if (ethers.getAddress(owner) !== ethers.getAddress(escrow.address)) {
          await releaseClaimProcessing(claimId);
          return {
            ok: false,
            error: 'Payout temporarily unavailable (escrow). Try again later.',
          };
        }
      } catch {
        await releaseClaimProcessing(claimId);
        return {
          ok: false,
          error: 'Payout temporarily unavailable (escrow). Try again later.',
        };
      }
      tx = await escrowSend(() => nft.transferFrom(escrow.address, toWallet, nftId));
    } else if (native) {
      const amountWei = ethers.parseEther(String(claim.amount_eth));
      tx = await escrowSend(() =>
        escrow.sendTransaction({
          to: toWallet,
          value: amountWei,
        })
      );
    } else {
      if (!token) {
        await releaseClaimProcessing(claimId);
        return { ok: false, error: `This ${symbol} claim has no token on record.` };
      }
      const erc20 = new ethers.Contract(token, ERC20_ABI, escrow);
      const { amount: amountTok } = await parseTokenUnits(erc20, claim.amount_eth);
      const tokBal = await erc20.balanceOf(escrow.address);
      if (tokBal < amountTok) {
        await releaseClaimProcessing(claimId);
        return {
          ok: false,
          error: 'Payout temporarily unavailable (escrow). Try again later.',
        };
      }
      tx = await escrowSend(() => erc20.transfer(toWallet, amountTok));
    }
    submitted = true;

    const receipt = await tx.wait(1);
    if (!receipt || receipt.status !== 1) {
      // Mined and reverted, so no value moved. Safe to make it claimable again.
      await releaseClaimProcessing(claimId);
      return { ok: false, error: 'Payout transaction failed.' };
    }

    const updated = await markClaimed(claimId, toAccountId, tx.hash);
    try {
      const { maybeMarkFirstTx } = require('../invite');
      const { getSupabase } = require('../supabase');
      await maybeMarkFirstTx(getSupabase(), {
        accountId: toAccountId,
        kind: 'claim_payout',
        amount: claim.amount_eth,
        ok: true,
        counterpartyAccountId: claim.from_account_id || null,
      });
    } catch (hookErr) {
      console.warn('[invite] first tx hook:', publicErrorMessage(hookErr));
    }
    return {
      ok: true,
      claim: updated,
      claimTxHash: tx.hash,
      explorerUrl: explorerTxUrl(chain, tx.hash),
    };
  } catch (err) {
    console.error('executeClaimPayout:', publicErrorMessage(err));
    if (!submitted) {
      try {
        await releaseClaimProcessing(claimId);
      } catch (releaseErr) {
        console.error('executeClaimPayout release:', publicErrorMessage(releaseErr));
      }
      return { ok: false, error: 'Payout failed. Try again shortly.' };
    }
    // Submitted but the outcome is unknown. Leave it in 'processing' on purpose:
    // a human checks the chain rather than the code guessing and paying twice.
    console.error(
      `[claim] ${claimId} left in processing after a submitted payout. Check escrow ${escrow.address} on-chain before releasing it.`
    );
    return {
      ok: false,
      error: 'Payout was sent but could not be confirmed. Check your balance before retrying.',
    };
  }
}

module.exports = {
  executeClaimHold,
  executeClaimRefund,
  executeClaimPayout,
};

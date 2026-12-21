import { formatUnits } from 'ethers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ANON_PARTY, OUTSIDE_PARTY, receiptAmount, receiptHash } from './receiptView.ts';
import { explorerTxUrl, getWebChain } from './dexServer';
import { maskUsername } from './receipts.ts';
import { requestByToken } from './merchantRequests.ts';
import { publicBusiness } from './businessProfile.ts';
import { PAYMENT_RECEIVER_CHAIN } from './paymentReceiver.ts';
import type { ReceiptCardProps } from '../components/ReceiptCard';
import { walletKey } from './walletKey.ts';

/**
 * The receipt of a paid merchant request (Merchant Mode slice 6), shown on
 * its page (/pay/o/{token}) with the shared receipt ticket
 * (components/ReceiptCard.tsx). Found by the request's 128-bit token only.
 *
 * Gross is everything the customer paid toward the request; the fee is what
 * FlizyCheckoutReceiver kept, as recorded (api_transactions.fee_amount); net is
 * what reached the business. The time and transaction are the settling
 * payment's (merchant_settlements). The customer is named as on every receipt:
 * @username only if they chose to be named on Scan, a masked username
 * otherwise, and a payer outside Flizy by no address at all. The business is
 * named by its business name and @username.
 */

type Db = SupabaseClient;
const DECIMALS: Record<string, number> = { ETH: 18, FLZ: 18, TUSD: 6 };

function human(units: bigint, decimals: number): string {
  const s = formatUnits(units, decimals);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** The receipt, or null when the request is not paid or cannot be read. */
export async function merchantReceipt(db: Db, token: string): Promise<ReceiptCardProps | null> {
  const req = await requestByToken(db, token);
  if (!req || req.status !== 'paid') return null;
  const { data: tx } = await db
    .from('api_transactions')
    .select('received_units, fee_amount, asset, settled_at, tx_hash')
    .eq('id', req.checkoutId)
    .maybeSingle();
  const row = tx as { received_units: string | number; fee_amount: string | null; asset: string; settled_at: string | null; tx_hash: string | null } | null;
  if (!row) return null;
  const decimals = DECIMALS[row.asset] ?? 18;
  const gross = BigInt(String(row.received_units ?? 0));
  const fee = row.fee_amount && /^[0-9]+$/.test(row.fee_amount) ? BigInt(row.fee_amount) : 0n;
  const net = gross > fee ? gross - fee : 0n;

  const [business, merchant, payer] = await Promise.all([
    publicBusiness(db, req.platformAccountId).catch(() => null),
    db.from('accounts').select('username').eq('id', req.platformAccountId).maybeSingle(),
    settlingPayer(db, req.checkoutId, row.tx_hash),
  ]);
  const merchantUsername = String((merchant.data as { username?: string | null } | null)?.username || '') || null;
  const businessName = business?.name || (merchantUsername ? `@${merchantUsername}` : ANON_PARTY);

  const txHash = row.tx_hash && /^0x[0-9a-f]{64}$/i.test(row.tx_hash) ? row.tx_hash : null;
  return {
    amount: receiptAmount(human(gross, decimals)),
    unit: req.assetLabel,
    usd: null,
    from: payer.label,
    fromKind: payer.kind,
    to: businessName,
    toKind: 'flizy',
    toIsFlizy: true,
    note: req.description,
    at: row.settled_at || req.paidAt || req.createdAt,
    network: PAYMENT_RECEIVER_CHAIN.name,
    txHash,
    hashLabel: txHash ? receiptHash(txHash) : null,
    explorerUrl: txHash ? explorerTxUrl(getWebChain(), txHash) : null,
    pagePath: `/pay/o/${token}`,
    imagePath: null,
    merchant: {
      business: businessName,
      username: merchantUsername,
      reference: req.reference,
      gross: receiptAmount(human(gross, decimals)),
      fee: fee > 0n ? receiptAmount(human(fee, decimals)) : null,
      net: receiptAmount(human(net, decimals)),
    },
  };
}

/** Who paid, from the settling payment's recorded payer address. */
async function settlingPayer(db: Db, checkoutId: string, txHash: string | null): Promise<{ label: string; kind: 'flizy' | 'wallet' }> {
  const outside = { label: OUTSIDE_PARTY, kind: 'wallet' as const };
  if (!txHash) return outside;
  const { data: receipts } = await db.from('api_payment_receipts').select('payer').eq('transaction_id', checkoutId).eq('tx_hash', txHash.toLowerCase()).limit(1);
  const address = String(((receipts || [])[0] as { payer?: string } | undefined)?.payer || '');
  const payerWallet = walletKey(address);
  if (!payerWallet) return outside;
  const { data } = await db.from('accounts').select('username, scan_show_username').eq('agent_wallet_lc', payerWallet).limit(1);
  const acct = (data || [])[0] as { username?: string | null; scan_show_username?: boolean | null } | undefined;
  if (!acct) return outside;
  if (!acct.username) return { label: ANON_PARTY, kind: 'flizy' };
  return { label: acct.scan_show_username === true ? `@${acct.username}` : maskUsername(acct.username), kind: 'flizy' };
}

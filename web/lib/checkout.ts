import { ethers } from 'ethers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { displaySafeLabel } from './sanitize.ts';
import { PAYOUT_ASSETS, plainAmount, type PayoutSymbol } from './apiPayouts.ts';
import { matchCheckoutPayments } from './apiPayments.ts';
import { paymentsInReceipt, type ExternalPayment } from './externalPay.ts';
import { checkoutPaidIn } from './checkoutQuote.ts';
import { CHECKOUT_RECEIVER } from './checkoutReceiver.ts';
import { listedBySymbol } from './listedTokens';
import { sendMerchantPaidNotices } from './merchantNotice.ts';
import { getDexAddresses } from './dexServer';

/**
 * The public side of a Flizy Pay API payment: what flizy.app/checkout/<id>
 * shows a payer, and the check of a payment they report.
 *
 * The page shows only what paying needs: the platform's Flizy-assigned name,
 * the amount, the wallet it goes to, the invoice id to put on chain, and the
 * state. Never the platform's reference or metadata, which can name its
 * customer. The id is a random UUID, so a checkout is found only through the
 * link the platform gave its customer.
 *
 * A checkout is paid through the receiver it was created for
 * (checkout_receiver). FlizyCheckoutReceiver takes Flizy's fee out of each
 * payment against a quote Flizy signed (./checkoutQuote.ts); a checkout from
 * before it has none and is paid through FlizyPaymentReceiver, with no fee.
 * A reported transaction is believed only as a pointer: its receipt must hold
 * an event from that checkout's receiver, and only that one, with this
 * checkout's invoice id, to the platform's wallet, in the checkout's asset.
 * So a checkout made for the fee-taking receiver cannot be paid around the
 * fee through the other. Each event is recorded once by api_record_payment,
 * the same function the VPS watcher uses, with the fee it carried.
 */

type CheckoutView = {
  id: string;
  state: string;
  platformName: string;
  amount: string;
  asset: PayoutSymbol;
  assetLabel: string;
  received: string;
  overpaid: boolean;
  payee: string;
  invoiceId: string;
  token: string | null;
  expiresAt: string;
  returnUrl: string | null;
  /** False while Flizy has paused the platform: the page then offers no way to pay. */
  platformEnabled: boolean;
  /** True only for a platform Flizy approved; one an account created itself has not been reviewed. */
  platformReviewed: boolean;
  /** The platform owner's @username, shown beside an unreviewed platform's name; null without one. */
  platformOwner: string | null;
  /** Server only, for paying from a Flizy account: base units, and the platform's own account. */
  amountUnits: bigint;
  receivedUnits: bigint;
  platformAccountId: string;
  /** FlizyCheckoutReceiver, lowercase, for a checkout paid through it; null for one paid through FlizyPaymentReceiver. */
  receiver: string | null;
  /** A merchant request's fee rate, fixed when it was made (web/lib/merchantRequests.ts); null for an API checkout. */
  fixedFeeBps: number | null;
};

type Row = {
  id: string;
  platform_id: string;
  state: string;
  amount: string;
  asset: string;
  received_units: string | number;
  overpaid: boolean;
  invoice_id: string;
  expires_at: string;
  return_url: string | null;
  checkout_receiver: string | null;
  source?: string | null;
  merchant_fee_bps?: number | null;
};

/** The token a payer sends for an asset; null for ETH. */
function checkoutToken(asset: PayoutSymbol): string | null {
  if (asset === 'ETH') return null;
  if (asset === 'TUSD') return ethers.getAddress(String(listedBySymbol('TUSD')?.address || ''));
  return ethers.getAddress(getDexAddresses().flz);
}

type PlatformRow = { account_id: string; display_name: string; wallet_address: string; enabled: boolean; created_by: string };

async function loadRow(db: SupabaseClient, id: string): Promise<{ row: Row; platform: PlatformRow; owner: string | null } | null> {
  const { data: row, error } = await db
    .from('api_transactions')
    .select('id, platform_id, state, amount, asset, received_units, overpaid, invoice_id, expires_at, return_url, checkout_receiver, source, merchant_fee_bps')
    .eq('id', id)
    .eq('kind', 'payment')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  const { data: platform, error: pErr } = await db
    .from('api_platforms')
    .select('account_id, display_name, wallet_address, enabled, created_by')
    .eq('id', (row as Row).platform_id)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!platform) return null;
  const { data: account, error: aErr } = await db.from('accounts').select('username').eq('id', platform.account_id).maybeSingle();
  if (aErr) throw new Error(aErr.message);
  const username = String(account?.username || '');
  return { row: row as Row, platform: platform as PlatformRow, owner: /^[a-z0-9_]{2,32}$/.test(username) ? username : null };
}

export async function loadCheckout(db: SupabaseClient, id: string): Promise<CheckoutView | null> {
  const found = await loadRow(db, id);
  if (!found) return null;
  const { row, platform, owner } = found;
  const asset = row.asset as PayoutSymbol;
  const meta = PAYOUT_ASSETS[asset];
  if (!meta) return null;
  return {
    id: row.id,
    state: row.state,
    platformName: displaySafeLabel(platform.display_name, 60) || 'A Flizy platform',
    amount: plainAmount(BigInt(row.amount), meta.decimals),
    asset,
    assetLabel: meta.label,
    received: plainAmount(BigInt(String(row.received_units ?? 0)), meta.decimals),
    overpaid: row.overpaid === true,
    payee: ethers.getAddress(platform.wallet_address),
    invoiceId: row.invoice_id,
    token: checkoutToken(asset),
    expiresAt: row.expires_at,
    returnUrl: row.return_url,
    platformEnabled: platform.enabled === true,
    platformReviewed: platform.created_by !== 'owner',
    platformOwner: owner,
    amountUnits: BigInt(row.amount),
    receivedUnits: BigInt(String(row.received_units ?? 0)),
    platformAccountId: platform.account_id,
    receiver: row.checkout_receiver ? row.checkout_receiver.toLowerCase() : null,
    fixedFeeBps: row.source === 'merchant' && Number.isInteger(row.merchant_fee_bps) ? (row.merchant_fee_bps as number) : null,
  };
}

type CheckoutPaymentIn = ExternalPayment & { feeUnits?: bigint };

/**
 * The payments in a receipt that belong to this checkout: from its receiver,
 * with its invoice id, to its wallet, in its asset. A receiver this site does
 * not know pays nothing.
 */
export function checkoutPaymentsIn(
  receipt: Parameters<typeof paymentsInReceipt>[0],
  view: { payee: string; invoiceId: string; asset: string; receiver: string | null }
): CheckoutPaymentIn[] {
  if (view.receiver) {
    if (view.receiver !== CHECKOUT_RECEIVER.toLowerCase()) return [];
    if (receipt.status !== 1) return paymentsInReceipt(receipt, view.payee);
    return checkoutPaidIn(receipt, view);
  }
  return matchCheckoutPayments(paymentsInReceipt(receipt, view.payee), view);
}

/**
 * Record each of them once. Returns what api_record_payment said for each. The
 * one that settles a merchant request also sends its notices.
 */
export async function recordCheckoutPayments(db: SupabaseClient, id: string, txHash: string, payments: CheckoutPaymentIn[]): Promise<string[]> {
  const found = await loadRow(db, id);
  if (!found) return [];
  const out: string[] = [];
  for (const p of payments) {
    const { data, error } = await db.rpc('api_record_payment', {
      p_transaction_id: id,
      p_tx_hash: txHash.toLowerCase(),
      p_log_index: p.logIndex,
      p_payer: p.payer,
      p_units: p.units.toString(),
      p_payee_account_id: found.platform.account_id,
      p_payee_address: p.payee,
      p_asset: p.asset,
      p_token_address: p.asset === 'ETH' ? null : p.token,
      p_amount_text: String(p.amount),
      p_fee_units: (p.feeUnits ?? 0n).toString(),
    });
    if (error) throw new Error(error.message);
    out.push(String(data));
    // The settling payment of a merchant request: its notices, once (./merchantNotice.ts).
    if (String(data) === 'confirmed') await sendMerchantPaidNotices(db, id, p.payer);
  }
  return out;
}

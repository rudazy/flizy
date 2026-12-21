import { formatUnits } from 'ethers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { displaySafeLabel } from './sanitize.ts';
import { notifyAllChannels } from './notifyChannels.ts';
import { siteOrigin } from './siteOrigin';
import { PAYMENT_RECEIVER_CHAIN } from './paymentReceiver.ts';
import { walletKey } from './walletKey.ts';

/**
 * The verified-payment notices of a merchant request (Merchant Mode slice 5),
 * sent by whichever side recorded the settling payment: here when the site
 * recorded it (in-app pay, or the checkout page reporting a transaction), or
 * lib/merchantNotice.js when the payment watcher did.
 *
 * Only after verification: the caller sends them only when api_record_payment
 * answered 'confirmed', which it does once per request. And only once: each
 * notice is first a bell row (account_notices) under a dedupe key unique per
 * account, merchant-paid:{request} for the business and merchant-paid-payer:
 * {request} for the customer; the chat messages go only when that row is new.
 *
 * The merchant sees the customer as @username when the customer is a Flizy
 * account with one, otherwise "a customer": never a phone, email or address.
 * The business name and the order number are the merchant's own words, so
 * they are flattened and stripped of braces before going in a chat message.
 *
 * Mirror of lib/merchantNotice.js; test/merchantNotice.test.js holds the two
 * texts equal.
 */

const DECIMALS: Record<string, number> = { ETH: 18, FLZ: 18, TUSD: 6 };
const LABELS: Record<string, string> = { ETH: 'ETH', FLZ: 'FLZ', TUSD: 'tUSD' };

/** Words from a merchant, safe in a chat message: one line, no control characters, no braces. */
function safe(raw: unknown, max: number): string {
  return displaySafeLabel(String(raw ?? '').replace(/[{}]/g, ''), max);
}

export type PaidNoticeInput = {
  units: string;
  asset: string;
  reference: string | null;
  businessName: string | null;
  payerUsername: string | null;
  link: string;
  network: string;
};

/** The two texts: the business's and the customer's. */
export function merchantPaidTexts(p: PaidNoticeInput): { merchant: string; payer: string } {
  const decimals = DECIMALS[p.asset] ?? 18;
  const amount = formatUnits(BigInt(p.units), decimals).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  const unit = LABELS[p.asset] ?? p.asset;
  const ref = p.reference ? safe(p.reference, 40) : '';
  const forRef = ref ? ` for ${ref}` : '';
  const who = p.payerUsername && /^[a-z][a-z0-9]{2,23}$/.test(p.payerUsername) ? `@${p.payerUsername}` : 'a customer';
  const business = safe(p.businessName, 50) || 'the business';
  const tail = `Verified on ${p.network}. Details: ${p.link}\nTestnet: no real value.`;
  return {
    merchant: `Payment received: ${amount} ${unit}${forRef} from ${who}. ${tail}`,
    payer: `Paid: ${amount} ${unit} to ${business}${forRef}. ${tail}`,
  };
}

type Db = SupabaseClient;

/**
 * Send the notices of a merchant request that has just settled. Never throws:
 * the payment is settled whatever happens here.
 */
export async function sendMerchantPaidNotices(db: Db, transactionId: string, payerAddress: string | null): Promise<void> {
  try {
    const { data: tx } = await db
      .from('api_transactions')
      .select('id, source, amount, received_units, asset, reference, public_token, platform_id')
      .eq('id', transactionId)
      .maybeSingle();
    const row = tx as { source?: string; amount: string; received_units: string | number; asset: string; reference: string | null; public_token: string | null; platform_id: string } | null;
    if (!row || row.source !== 'merchant' || !row.public_token) return;
    const { data: platform } = await db.from('api_platforms').select('account_id').eq('id', row.platform_id).maybeSingle();
    const merchantId = (platform as { account_id?: string } | null)?.account_id;
    if (!merchantId) return;
    const { data: merchant } = await db.from('accounts').select('business_name').eq('id', merchantId).maybeSingle();
    let payer: { id: string; username: string | null } | null = null;
    const payerWallet = walletKey(payerAddress);
    if (payerWallet) {
      const { data } = await db.from('accounts').select('id, username').eq('agent_wallet_lc', payerWallet).limit(1);
      const found = (data || [])[0] as { id: string; username: string | null } | undefined;
      if (found && found.id !== merchantId) payer = found;
    }
    const texts = merchantPaidTexts({
      units: String(row.received_units ?? row.amount),
      asset: row.asset,
      reference: row.reference,
      businessName: (merchant as { business_name?: string | null } | null)?.business_name ?? null,
      payerUsername: payer?.username ?? null,
      link: `${siteOrigin()}/pay/o/${row.public_token}`,
      network: PAYMENT_RECEIVER_CHAIN.name,
    });
    await notifyOnce(db, merchantId, `merchant-paid:${transactionId}`, texts.merchant);
    if (payer) await notifyOnce(db, payer.id, `merchant-paid-payer:${transactionId}`, texts.payer);
  } catch (err) {
    console.warn(`[merchant notice] ${transactionId}: ${err instanceof Error ? err.message : 'failed'}`);
  }
}

/** The bell row first; the chat messages only when it is new. */
async function notifyOnce(db: Db, accountId: string, dedupeKey: string, body: string): Promise<void> {
  const { data, error } = await db
    .from('account_notices')
    .insert({ account_id: accountId, kind: 'payment', body: body.slice(0, 600), dedupe_key: dedupeKey })
    .select('id');
  // A unique violation means it was already sent: nothing more to do.
  if (error || !data || data.length === 0) return;
  await notifyAllChannels(accountId, body);
}

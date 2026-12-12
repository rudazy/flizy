import { randomBytes } from 'crypto';
import { formatUnits, parseUnits } from 'ethers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PAYOUT_ASSETS } from './apiPayouts.ts';
import { newInvoiceId } from './apiPayments.ts';
import { activeFeeConfig } from './feeQuote.ts';
import { hasControlChars } from './sanitize.ts';
import { ClientError } from './apiError.ts';

/**
 * Merchant order requests (Merchant Mode slice 3).
 *
 * A request is a Flizy Pay API checkout (api_transactions kind 'payment',
 * source 'merchant'), made here from the app for the signed-in business, never
 * with an API key. It is paid, verified and recorded like every checkout
 * (web/lib/checkout.ts, api_record_payment): the invoice id written on chain is
 * 32 random bytes, and nothing the merchant typed goes on chain.
 *
 * What a merchant request adds (migration 20261211140000_merchant_requests.sql):
 *   - a share token of 128 random bits, the link's id (/pay/o/{token});
 *   - a reference (up to 40 characters) and a description (up to 140),
 *     database only;
 *   - the merchant fee, fixed when the request is made;
 *   - a cancel, from pending only.
 *
 * Requests are in tUSD, a stable value. tUSD is testnet only: a real
 * stablecoin is a mainnet blocker.
 *
 * Platform: an account has at most one (api_platforms.account_id is unique).
 * A business that already has a developer platform uses it; one that has none
 * gets a platform marked created_by 'merchant', which the Developers tab treats
 * as no platform until its owner accepts the API terms (web/lib/apiPlatforms.ts).
 * Merchant requests write no webhook events, and the API, the Developers tab and
 * the traction stats leave them out.
 */

export const REQUEST_ASSET = 'TUSD' as const;
export const REFERENCE_MAX = 40;
export const DESCRIPTION_MAX = 140;
export const EXPIRY_DEFAULT_HOURS = 72;
export const EXPIRY_MIN_HOURS = 1;
export const EXPIRY_MAX_HOURS = 7 * 24;
/** The largest request, in tUSD: a testnet usability pilot, not a ceiling on real trade. */
export const AMOUNT_MAX = 1_000_000;
const AMOUNT_RE = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

export const REQUEST_COLUMNS =
  'id, state, amount, asset, reference, description, public_token, merchant_fee_bps, received_units, overpaid, expires_at, created_at, settled_at, cancelled_at, tx_hash, fee_amount';

type Db = SupabaseClient;

export type RequestRow = {
  id: string;
  state: string;
  amount: string;
  asset: string;
  reference: string | null;
  description: string | null;
  public_token: string;
  merchant_fee_bps: number;
  received_units: string | number;
  overpaid: boolean;
  expires_at: string;
  created_at: string;
  settled_at: string | null;
  cancelled_at: string | null;
  tx_hash: string | null;
  fee_amount: string | null;
};

/**
 * What a merchant and a customer see:
 *   pending     open, nothing received
 *   partly_paid open, part received (the customer can pay the rest)
 *   processing  a payment is being settled
 *   paid        settled (overpaid flags an excess to return)
 *   expired     closed by time; partlyPaid flags a part to refund by hand
 *   cancelled   cancelled by the merchant
 *   failed      failed
 */
export type RequestStatus = 'pending' | 'partly_paid' | 'processing' | 'paid' | 'expired' | 'cancelled' | 'failed';

export type RequestView = {
  id: string;
  token: string;
  status: RequestStatus;
  amount: string;
  received: string;
  /** What was paid over the amount, when overpaid; the merchant returns it. */
  excess: string | null;
  asset: string;
  assetLabel: string;
  reference: string | null;
  description: string | null;
  feeBps: number;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  txHash: string | null;
  /** An expired request with part paid: the merchant refunds it by hand. */
  refundDue: boolean;
};

export function requestStatus(row: Pick<RequestRow, 'state' | 'received_units' | 'expires_at'>, now: number = Date.now()): RequestStatus {
  const received = BigInt(String(row.received_units ?? 0));
  switch (row.state) {
    case 'confirmed':
      return 'paid';
    case 'submitted':
      return 'processing';
    case 'cancelled':
      return 'cancelled';
    case 'failed':
      return 'failed';
    case 'expired':
      return 'expired';
    case 'accepted':
      // The watcher moves it to expired; until then, past its time it is expired.
      if (Date.parse(row.expires_at) <= now) return 'expired';
      return received > 0n ? 'partly_paid' : 'pending';
    default:
      return 'failed';
  }
}

export function requestView(row: RequestRow, now: number = Date.now()): RequestView {
  const meta = PAYOUT_ASSETS[row.asset as keyof typeof PAYOUT_ASSETS] || PAYOUT_ASSETS.TUSD;
  const amount = BigInt(row.amount);
  const received = BigInt(String(row.received_units ?? 0));
  const status = requestStatus(row, now);
  return {
    id: row.id,
    token: row.public_token,
    status,
    amount: formatUnits(amount, meta.decimals),
    received: formatUnits(received, meta.decimals),
    excess: row.overpaid && received > amount ? formatUnits(received - amount, meta.decimals) : null,
    asset: meta.symbol,
    assetLabel: meta.label,
    reference: row.reference,
    description: row.description,
    feeBps: row.merchant_fee_bps,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    paidAt: status === 'paid' ? row.settled_at : null,
    cancelledAt: row.cancelled_at,
    txHash: row.tx_hash,
    refundDue: status === 'expired' && received > 0n,
  };
}

export class RequestRefused extends ClientError {
  code: 'amount' | 'reference' | 'description' | 'expiry' | 'characters' | 'not_business' | 'no_wallet' | 'not_found' | 'not_pending' | 'unavailable';
  constructor(code: RequestRefused['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export type NewRequest = { amountUnits: bigint; reference: string | null; description: string | null; expiresInHours: number };

/** A request from what the merchant sent, checked. Throws RequestRefused. */
export function parseNewRequest(input: Record<string, unknown>): NewRequest {
  const amount = typeof input.amount === 'string' ? input.amount.trim() : typeof input.amount === 'number' ? String(input.amount) : '';
  if (!AMOUNT_RE.test(amount) || Number(amount) <= 0 || Number(amount) > AMOUNT_MAX) {
    throw new RequestRefused('amount', `Enter an amount above 0 and up to ${AMOUNT_MAX} with at most 6 decimals.`);
  }
  const text = (v: unknown, max: number, code: 'reference' | 'description'): string | null => {
    if (v == null || v === '') return null;
    if (typeof v !== 'string') throw new RequestRefused(code, 'That text cannot be used.');
    if (hasControlChars(v)) throw new RequestRefused('characters', 'Remove the special characters and try again.');
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t) return null;
    if (t.length > max) throw new RequestRefused(code, `Keep it to ${max} characters.`);
    return t;
  };
  const hoursRaw = input.expiresInHours == null || input.expiresInHours === '' ? EXPIRY_DEFAULT_HOURS : Number(input.expiresInHours);
  if (!Number.isInteger(hoursRaw) || hoursRaw < EXPIRY_MIN_HOURS || hoursRaw > EXPIRY_MAX_HOURS) {
    throw new RequestRefused('expiry', `Choose between ${EXPIRY_MIN_HOURS} and ${EXPIRY_MAX_HOURS} hours.`);
  }
  return {
    amountUnits: parseUnits(amount, PAYOUT_ASSETS[REQUEST_ASSET].decimals),
    reference: text(input.reference, REFERENCE_MAX, 'reference'),
    description: text(input.description, DESCRIPTION_MAX, 'description'),
    expiresInHours: hoursRaw,
  };
}

/** A share token: 128 random bits, base64url, 22 characters. */
export function newShareToken(): string {
  return randomBytes(16).toString('base64url');
}

type PlatformRow = { id: string; wallet_address: string; enabled: boolean; created_by: string };

/**
 * The platform the business's requests belong to: the account's own, or a new
 * merchant one. Only a business with a Flizy wallet. The platform's wallet must
 * be the account's own, since payments go to it.
 */
export async function merchantPlatform(db: Db, accountId: string, opts: { create: boolean } = { create: true }): Promise<PlatformRow | null> {
  const { data: acct, error: aErr } = await db
    .from('accounts')
    .select('is_business, agent_wallet_address, business_name, username')
    .eq('id', accountId)
    .maybeSingle();
  if (aErr) throw new Error(aErr.message);
  const a = acct as { is_business?: boolean | null; agent_wallet_address?: string | null; business_name?: string | null; username?: string | null } | null;
  if (!a?.is_business) throw new RequestRefused('not_business', 'Turn Business on first.');
  const wallet = String(a.agent_wallet_address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) throw new RequestRefused('no_wallet', 'Your Flizy wallet is not ready yet. Try again in a minute.');

  const read = async () => {
    const { data, error } = await db.from('api_platforms').select('id, wallet_address, enabled, created_by').eq('account_id', accountId).maybeSingle();
    if (error) throw new Error(error.message);
    return data as PlatformRow | null;
  };
  let platform = await read();
  if (!platform && opts.create) {
    const name = (a.business_name || (a.username ? `@${a.username}` : 'Flizy business')).slice(0, 60);
    const { error } = await db.from('api_platforms').insert({
      account_id: accountId,
      display_name: name,
      wallet_address: wallet,
      enabled: true,
      fee_bps: 0,
      created_by: 'merchant',
    });
    // Two first requests at once: the other one made it.
    if (error && error.code !== '23505') throw new Error(error.message);
    platform = await read();
  }
  if (!platform) return null;
  if (String(platform.wallet_address).toLowerCase() !== wallet) {
    throw new RequestRefused('unavailable', 'Requests are not available for this account. Contact Flizy.');
  }
  return platform;
}

/**
 * Make a request. The caller has checked the session and the rate limit, and
 * passes the receiver new checkouts are paid through (checkoutQuote.ts
 * receiverForNewCheckout), so a wrong signing key refuses here too.
 */
export async function createRequest(
  db: Db,
  accountId: string,
  req: NewRequest,
  receiver: string | null,
  now: number = Date.now()
): Promise<RequestView> {
  const platform = await merchantPlatform(db, accountId);
  if (!platform) throw new RequestRefused('unavailable', 'Requests are not available right now.');
  if (!platform.enabled) throw new RequestRefused('unavailable', 'Requests are paused for this account. Contact Flizy.');
  // Fixed now: a request keeps this fee whenever it is paid.
  const feeBps = activeFeeConfig()?.merchantBps ?? 0;
  const { data, error } = await db
    .from('api_transactions')
    .insert({
      platform_id: platform.id,
      key_id: null,
      kind: 'payment',
      state: 'accepted',
      source: 'merchant',
      reference: req.reference,
      description: req.description,
      request: { asset: REQUEST_ASSET, amount: req.amountUnits.toString(), expires_in_hours: req.expiresInHours },
      amount: req.amountUnits.toString(),
      asset: REQUEST_ASSET,
      invoice_id: newInvoiceId(),
      public_token: newShareToken(),
      merchant_fee_bps: feeBps,
      expires_at: new Date(now + req.expiresInHours * 3600 * 1000).toISOString(),
      checkout_receiver: receiver,
    })
    .select(REQUEST_COLUMNS)
    .single();
  if (error || !data) throw new Error(error?.message || 'request insert failed');
  return requestView(data as RequestRow, now);
}

/** The business's requests, newest first. */
export async function listRequests(db: Db, accountId: string, limit = 50, now: number = Date.now()): Promise<RequestView[]> {
  const platform = await merchantPlatform(db, accountId, { create: false });
  if (!platform) return [];
  const { data, error } = await db
    .from('api_transactions')
    .select(REQUEST_COLUMNS)
    .eq('platform_id', platform.id)
    .eq('source', 'merchant')
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100));
  if (error) throw new Error(error.message);
  return ((data || []) as RequestRow[]).map((r) => requestView(r, now));
}

/**
 * Cancel a pending request: open, nothing received, not expired. Only the
 * business's own, through api_transition, which allows it only from accepted.
 */
export async function cancelRequest(db: Db, accountId: string, id: string, now: number = Date.now()): Promise<RequestView> {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new RequestRefused('not_found', 'That request was not found.');
  const platform = await merchantPlatform(db, accountId, { create: false });
  if (!platform) throw new RequestRefused('not_found', 'That request was not found.');
  const { data, error } = await db
    .from('api_transactions')
    .select(REQUEST_COLUMNS)
    .eq('id', id)
    .eq('platform_id', platform.id)
    .eq('source', 'merchant')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new RequestRefused('not_found', 'That request was not found.');
  if (requestStatus(data as RequestRow, now) !== 'pending') {
    throw new RequestRefused('not_pending', 'Only a pending request with nothing paid can be cancelled.');
  }
  const { error: tErr } = await db.rpc('api_transition', { p_transaction_id: id, p_to_state: 'cancelled', p_detail: {} });
  // A payment that landed in between wins: the move from accepted is refused.
  if (tErr) throw new RequestRefused('not_pending', 'Only a pending request with nothing paid can be cancelled.');
  const { data: after, error: rErr } = await db.from('api_transactions').select(REQUEST_COLUMNS).eq('id', id).single();
  if (rErr || !after) throw new Error(rErr?.message || 'request read failed');
  return requestView(after as RequestRow, now);
}

/** What the public request page shows, found by its share token only. */
export type PublicRequest = RequestView & { checkoutId: string; platformAccountId: string };

export async function requestByToken(db: Db, token: string, now: number = Date.now()): Promise<PublicRequest | null> {
  if (!TOKEN_RE.test(String(token))) return null;
  const { data, error } = await db
    .from('api_transactions')
    .select(`${REQUEST_COLUMNS}, platform_id`)
    .eq('public_token', token)
    .eq('source', 'merchant')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as RequestRow & { platform_id: string };
  const { data: p, error: pErr } = await db.from('api_platforms').select('account_id').eq('id', row.platform_id).maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!p) return null;
  return { ...requestView(row, now), checkoutId: row.id, platformAccountId: String((p as { account_id: string }).account_id) };
}

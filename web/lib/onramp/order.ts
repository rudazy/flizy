/**
 * A fiat_onramp_orders row built from a stored quote.
 *
 * The order copies the quote's amounts and charges exactly (the database then
 * freezes them), delivers only to the account's own Flizy wallet, and carries
 * the caller's idempotency key so a retried request cannot make a second
 * order. A quote that belongs to another account, or that has run out, is
 * refused. Explicit extensions, so node --test loads this file directly.
 */

import { ADDRESS_RE } from './model.ts';
import { quoteStillValid, type QuoteRow } from './quote.ts';

export class OrderError extends Error {}

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,200}$/;

export type StoredQuote = QuoteRow & { id: string };

export type OrderRow = {
  account_id: string;
  quote_id: string;
  provider: string;
  idempotency_key: string;
  state: 'created';
  destination_address: string;
  payment_method: string;
  country: string;
  fiat_currency: string;
  fiat_amount_minor: string;
  asset: string;
  network: string;
  crypto_amount_base: string;
  crypto_decimals: number;
  provider_fee_minor: string;
  provider_spread_minor: string;
  flizy_fee_minor: string;
  network_fee_minor: string;
  tax_minor: string;
  total_minor: string;
};

export function orderRow(input: {
  accountId: string;
  /** The account's own Flizy wallet, from accounts.agent_wallet_address. */
  walletAddress: string | null;
  quote: StoredQuote;
  idempotencyKey: string;
  now?: Date;
}): OrderRow {
  const { accountId, walletAddress, quote, idempotencyKey } = input;
  if (!accountId || quote.account_id !== accountId) throw new OrderError('quote belongs to another account');
  if (!walletAddress || !ADDRESS_RE.test(walletAddress)) throw new OrderError('no wallet to deliver to');
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new OrderError('bad idempotency key');
  if (!quoteStillValid(quote.expires_at, input.now ?? new Date())) throw new OrderError('quote expired');
  return {
    account_id: accountId,
    quote_id: quote.id,
    provider: quote.provider,
    idempotency_key: idempotencyKey,
    state: 'created',
    destination_address: walletAddress,
    payment_method: quote.payment_method,
    country: quote.country,
    fiat_currency: quote.fiat_currency,
    fiat_amount_minor: quote.fiat_amount_minor,
    asset: quote.asset,
    network: quote.network,
    crypto_amount_base: quote.crypto_amount_base,
    crypto_decimals: quote.crypto_decimals,
    provider_fee_minor: quote.provider_fee_minor,
    provider_spread_minor: quote.provider_spread_minor,
    flizy_fee_minor: quote.flizy_fee_minor,
    network_fee_minor: quote.network_fee_minor,
    tax_minor: quote.tax_minor,
    total_minor: quote.total_minor,
  };
}

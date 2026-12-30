/**
 * A provider quote checked and turned into a fiat_onramp_quotes row.
 *
 * A quote that is malformed, already expired or about to expire is refused,
 * so an order is never priced on stale numbers. The Flizy fee is added on top
 * of what the provider charges, and the total is what the user pays; every
 * charge is stored on its own line. Explicit extensions, so node --test loads
 * this file directly.
 */

import { ASSET_RE, COUNTRY_RE, CURRENCY_RE, isDeliveryNetwork, isPaymentMethod } from './model.ts';
import { flizyFeeMinor, type FeeTier } from './fees.ts';
import type { ProviderQuote } from './provider.ts';

/** A quote must still have this long to run when it is stored or used. */
export const QUOTE_MIN_REMAINING_MS = 30_000;

export class QuoteError extends Error {}

export type QuoteRow = {
  account_id: string;
  provider: string;
  provider_quote_id: string | null;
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
  expires_at: string;
};

export function quoteStillValid(expiresAt: Date | string, now: Date = new Date()): boolean {
  const at = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
  return Number.isFinite(at) && at - now.getTime() >= QUOTE_MIN_REMAINING_MS;
}

/** Check a provider quote and price it with the Flizy fee. Throws QuoteError on anything wrong. */
export function quoteRow(accountId: string, quote: ProviderQuote, tiers: FeeTier[], now: Date = new Date()): QuoteRow {
  if (!accountId) throw new QuoteError('no account');
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(quote.provider)) throw new QuoteError('bad provider');
  if (!isPaymentMethod(quote.paymentMethod)) throw new QuoteError('bad payment method');
  if (!COUNTRY_RE.test(quote.country) || !CURRENCY_RE.test(quote.fiatCurrency)) throw new QuoteError('bad country or currency');
  if (!ASSET_RE.test(quote.asset)) throw new QuoteError('bad asset');
  if (!isDeliveryNetwork(quote.network)) throw new QuoteError('network not delivered');
  if (!Number.isInteger(quote.cryptoDecimals) || quote.cryptoDecimals < 0 || quote.cryptoDecimals > 36) throw new QuoteError('bad decimals');
  if (quote.fiatAmountMinor <= 0n) throw new QuoteError('amount must be positive');
  if (quote.cryptoAmountBase <= 0n) throw new QuoteError('nothing would be delivered');
  for (const part of [quote.providerFeeMinor, quote.providerSpreadMinor, quote.networkFeeMinor, quote.taxMinor]) {
    if (part < 0n) throw new QuoteError('a charge is negative');
  }
  if (quote.providerFeeMinor + quote.providerSpreadMinor + quote.networkFeeMinor + quote.taxMinor >= quote.fiatAmountMinor) {
    throw new QuoteError('charges would take the whole amount');
  }
  if (quote.providerQuoteId != null && (quote.providerQuoteId.length < 1 || quote.providerQuoteId.length > 200)) throw new QuoteError('bad quote id');
  if (!quoteStillValid(quote.expiresAt, now)) throw new QuoteError('quote expired');

  const flizy = flizyFeeMinor(quote.fiatAmountMinor, quote.fiatCurrency, quote.provider, tiers);
  return {
    account_id: accountId,
    provider: quote.provider,
    provider_quote_id: quote.providerQuoteId,
    payment_method: quote.paymentMethod,
    country: quote.country,
    fiat_currency: quote.fiatCurrency,
    fiat_amount_minor: quote.fiatAmountMinor.toString(),
    asset: quote.asset,
    network: quote.network,
    crypto_amount_base: quote.cryptoAmountBase.toString(),
    crypto_decimals: quote.cryptoDecimals,
    provider_fee_minor: quote.providerFeeMinor.toString(),
    provider_spread_minor: quote.providerSpreadMinor.toString(),
    flizy_fee_minor: flizy.toString(),
    network_fee_minor: quote.networkFeeMinor.toString(),
    tax_minor: quote.taxMinor.toString(),
    total_minor: (quote.fiatAmountMinor + flizy).toString(),
    expires_at: quote.expiresAt.toISOString(),
  };
}

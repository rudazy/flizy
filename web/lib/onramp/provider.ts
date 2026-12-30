/**
 * The contract every on-ramp provider adapter implements.
 *
 * This is Flizy's own shape, not any provider's API: each adapter maps its
 * provider's fields onto it, and nothing outside an adapter knows a provider's
 * field names. Amounts are bigint: fiat in whole minor units (cents, kobo),
 * crypto in base units with their decimals stated.
 *
 * No adapter implements it yet; the first is Transak, sandbox only. No
 * imports apart from types, so node --test loads
 * this file directly.
 */

import type { DeliveryNetwork, OrderState, PaymentMethod } from './model.ts';

export type CapabilityRequest = {
  country: string;
  fiatCurrency: string;
  asset: string;
  network: DeliveryNetwork;
  paymentMethod: PaymentMethod;
};

/** What a provider says it supports for one route, and what it requires. */
export type ProviderCapabilities = {
  supported: boolean;
  /** The provider's own requirement: Flizy never decides an exemption itself. */
  verification: 'provider_kyc' | 'provider_simplified' | 'unknown';
  minFiatMinor: bigint | null;
  maxFiatMinor: bigint | null;
};

export type QuoteRequest = CapabilityRequest & {
  /** What the user wants to pay, in minor units of fiatCurrency. */
  fiatAmountMinor: bigint;
  destinationAddress: string;
};

/** A provider quote in Flizy's terms. Every charge is its own line. */
export type ProviderQuote = {
  provider: string;
  providerQuoteId: string | null;
  paymentMethod: PaymentMethod;
  country: string;
  fiatCurrency: string;
  /** What the provider charges for the crypto, its own fees included. */
  fiatAmountMinor: bigint;
  asset: string;
  network: DeliveryNetwork;
  cryptoAmountBase: bigint;
  cryptoDecimals: number;
  providerFeeMinor: bigint;
  providerSpreadMinor: bigint;
  networkFeeMinor: bigint;
  taxMinor: bigint;
  expiresAt: Date;
};

export type EligibilityRequest = CapabilityRequest & { fiatAmountMinor: bigint };

export type ProviderEligibility = { eligible: boolean; verification: ProviderCapabilities['verification']; reason: string | null };

export type CreateOrderRequest = {
  orderId: string;
  quote: ProviderQuote;
  destinationAddress: string;
  /** Sandbox only until activation; an adapter refuses anything else. */
  environment: 'sandbox';
};

export type ProviderOrder = {
  providerOrderId: string;
  /** Where the user completes payment with the provider, if the flow is hosted. */
  checkoutUrl: string | null;
  state: OrderState;
};

export type ProviderOrderStatus = {
  providerOrderId: string;
  state: OrderState;
  /** Set once the provider reports the on-chain delivery. */
  deliveryTxHash: string | null;
  deliveredAmountBase: bigint | null;
};

export type WebhookRequest = { headers: Record<string, string>; rawBody: string };

export type VerifiedWebhook = {
  providerEventId: string;
  providerOrderId: string | null;
  eventType: string;
  state: OrderState | null;
  /** The verified payload, as stored in fiat_provider_events. */
  payload: Record<string, unknown>;
};

export type RefundRequest = { providerOrderId: string; amountMinor: bigint; fiatCurrency: string; reason: string };

export type RefundResult = { providerRefundId: string; status: 'requested' | 'pending' | 'completed' | 'failed' | 'rejected' };

export interface FiatOnRampProvider {
  readonly name: string;
  getCapabilities(input: CapabilityRequest): Promise<ProviderCapabilities>;
  getQuote(input: QuoteRequest): Promise<ProviderQuote>;
  checkEligibility(input: EligibilityRequest): Promise<ProviderEligibility>;
  createOrder(input: CreateOrderRequest): Promise<ProviderOrder>;
  getOrderStatus(providerOrderId: string): Promise<ProviderOrderStatus>;
  /** Throws on a bad or missing signature; never returns an unverified payload. */
  verifyWebhook(request: WebhookRequest): Promise<VerifiedWebhook>;
  requestRefund?(input: RefundRequest): Promise<RefundResult>;
}

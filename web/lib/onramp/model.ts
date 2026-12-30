/**
 * The on-ramp's vocabulary: order states, the moves between them, payment
 * methods and where crypto may be delivered.
 *
 * The moves mirror public.fiat_onramp_transition_allowed in
 * supabase/migrations/20261230120000_fiat_onramp_foundation.sql, which the
 * database enforces on every write; test/onrampServices.test.js fails if the
 * two ever differ. Checking here as well lets a service refuse a move before
 * it reaches the database.
 *
 * No imports, so node --test loads this file directly.
 */

export const ORDER_STATES = [
  'created',
  'quoted',
  'eligibility_checked',
  'payment_pending',
  'payment_authorised',
  'settlement_pending',
  'delivered_reconciled',
  'available',
  'failed',
  'cancelled',
  'expired',
  'refunded',
  'partially_refunded',
  'disputed',
  'under_review',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

/** States an order never leaves. */
export const FINAL_STATES: readonly OrderState[] = ['failed', 'cancelled', 'expired', 'refunded'];

const MOVES: Readonly<Record<OrderState, readonly OrderState[]>> = {
  created: ['quoted', 'failed', 'cancelled', 'expired'],
  quoted: ['eligibility_checked', 'failed', 'cancelled', 'expired'],
  eligibility_checked: ['payment_pending', 'under_review', 'failed', 'cancelled', 'expired'],
  payment_pending: ['payment_authorised', 'failed', 'cancelled', 'expired'],
  payment_authorised: ['settlement_pending', 'under_review', 'disputed', 'refunded', 'failed'],
  settlement_pending: ['delivered_reconciled', 'under_review', 'disputed', 'refunded', 'failed'],
  delivered_reconciled: ['available', 'under_review', 'disputed', 'refunded', 'partially_refunded'],
  available: ['disputed', 'refunded', 'partially_refunded'],
  under_review: ['payment_authorised', 'settlement_pending', 'delivered_reconciled', 'available', 'refunded', 'failed'],
  disputed: ['available', 'refunded', 'partially_refunded', 'under_review'],
  partially_refunded: ['refunded', 'disputed'],
  failed: [],
  cancelled: [],
  expired: [],
  refunded: [],
};

export function isOrderState(value: unknown): value is OrderState {
  return typeof value === 'string' && (ORDER_STATES as readonly string[]).includes(value);
}

/** Whether an order may move from one state to another. */
export function canMove(from: OrderState, to: OrderState): boolean {
  return MOVES[from].includes(to);
}

/** Every allowed move, for the drift test against the database function. */
export function allMoves(): Array<[OrderState, OrderState]> {
  return ORDER_STATES.flatMap((from) => MOVES[from].map((to) => [from, to] as [OrderState, OrderState]));
}

export const PAYMENT_METHODS = ['card_visa', 'card_mastercard', 'apple_pay', 'google_pay', 'bank_transfer', 'local'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value);
}

/**
 * Networks crypto may be delivered on: GIWA itself, so a delivery lands in the
 * account's own Flizy wallet with no bridge. The network stays a field on every
 * quote and order so another chain can be added later; none is today, and there
 * is no bridging code.
 */
export const DELIVERY_NETWORKS = ['giwa', 'giwa_sepolia'] as const;
export type DeliveryNetwork = (typeof DELIVERY_NETWORKS)[number];

export function isDeliveryNetwork(value: unknown): value is DeliveryNetwork {
  return typeof value === 'string' && (DELIVERY_NETWORKS as readonly string[]).includes(value);
}

/**
 * Countries this card on-ramp does not serve, and why. Nigeria is served by a
 * separate route (Quidax), never by the card providers here.
 */
export const EXCLUDED_COUNTRIES: Readonly<Record<string, string>> = {
  NG: 'served_by_other_route',
};

export const COUNTRY_RE = /^[A-Z]{2}$/;
export const CURRENCY_RE = /^[A-Z]{3}$/;
export const ASSET_RE = /^[A-Za-z0-9]{1,16}$/;
export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

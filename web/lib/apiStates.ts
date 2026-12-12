/**
 * The one state machine for Flizy Pay API payments and payouts.
 *
 * The database enforces it: api_transition(), last defined in
 * supabase/migrations/20261211140000_merchant_requests.sql, refuses any move not
 * listed here (DB_TRANSITIONS, which adds the merchant-only cancel) and writes
 * the move's webhook event in the same transaction (none for a merchant request). This
 * file mirrors that list for the app, and test/apiFoundation.test.js keeps the
 * two equal.
 *
 * `accepted` means Flizy took the request. It is never a completed payment, and
 * nothing may show or report it as one; only `confirmed` and `refunded` are.
 *
 * No imports, so node --test loads this file directly.
 */

export const API_STATES = [
  'accepted',
  'queued',
  'submitted',
  'confirmed',
  'claim_pending',
  'failed',
  'expired',
  'refund_pending',
  'refunded',
] as const;

export type ApiState = (typeof API_STATES)[number];

/** Where each state may go next. A state with no entry is final. */
export const API_TRANSITIONS: Readonly<Record<ApiState, readonly ApiState[]>> = {
  accepted: ['queued', 'submitted', 'expired', 'failed'],
  queued: ['submitted', 'failed'],
  submitted: ['confirmed', 'claim_pending', 'failed'],
  claim_pending: ['confirmed', 'expired', 'refund_pending'],
  expired: ['refund_pending'],
  refund_pending: ['refunded'],
  confirmed: [],
  failed: [],
  refunded: [],
};

export function isApiState(value: unknown): value is ApiState {
  return typeof value === 'string' && (API_STATES as readonly string[]).includes(value);
}

export function canTransition(from: ApiState, to: ApiState): boolean {
  return API_TRANSITIONS[from].includes(to);
}

export function isFinal(state: ApiState): boolean {
  return API_TRANSITIONS[state].length === 0;
}

/** Money reached its destination, or came back. Nothing else counts as completed. */
export function isCompleted(state: ApiState): boolean {
  return state === 'confirmed' || state === 'refunded';
}

/**
 * States only Merchant Mode uses (supabase/migrations/20261211140000_merchant_requests.sql).
 * The API never returns them: it leaves merchant requests out.
 */
export const MERCHANT_ONLY_STATES = ['cancelled'] as const;
export type DbState = ApiState | (typeof MERCHANT_ONLY_STATES)[number];

/**
 * Every move api_transition() allows, merchant requests included: the API's
 * moves plus a pending request cancelled by its merchant. test/apiFoundation.test.js
 * keeps this equal to the latest definition of the function.
 */
export const DB_TRANSITIONS: Readonly<Record<DbState, readonly DbState[]>> = {
  ...API_TRANSITIONS,
  accepted: [...API_TRANSITIONS.accepted, 'cancelled'],
  cancelled: [],
};

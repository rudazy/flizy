/**
 * The on-ramp funding backend: price a provider quote, then place an order.
 *
 * Both refuse unless the module switch is on. Neither calls a provider: the
 * caller (an adapter, later) supplies the provider's quote, and nothing here
 * moves money or crypto. Placing an order checks eligibility first (Nigeria on
 * its own route, GIWA delivery only, an offered route, the provider's
 * verification, every limit), then asks the database to create it, which
 * checks the limits again under a per-account lock: the site's check stops a
 * request early, the database's is the one that counts.
 *
 * Explicit extensions, so node --test loads this file directly with a fake db.
 */

import type { OnrampConfig } from './config.ts';
import { checkEligibility } from './eligibility.ts';
import { IDEMPOTENCY_KEY_RE, type StoredQuote } from './order.ts';
import type { ProviderQuote } from './provider.ts';
import { quoteRow } from './quote.ts';
import {
  createOrder,
  loadFeeTiers,
  loadLimits,
  loadMethods,
  loadQuote,
  loadWallet,
  recentSpend,
  saveQuote,
  type CreateRefusal,
  type OnrampDb,
} from './store.ts';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ServiceError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function open(config: OnrampConfig): void {
  if (!config.moduleEnabled) throw new ServiceError('module_off');
}

/** Check a provider's quote, add the Flizy fee (0 unless a tier is enabled) and store it. */
export async function priceQuote(
  db: OnrampDb,
  config: OnrampConfig,
  accountId: string,
  quote: ProviderQuote,
  now: Date = new Date()
): Promise<StoredQuote> {
  open(config);
  if (!UUID_RE.test(accountId)) throw new ServiceError('bad_account');
  const tiers = await loadFeeTiers(db, quote.fiatCurrency);
  return saveQuote(db, quoteRow(accountId, quote, tiers, now));
}

export type PlaceOutcome =
  | { kind: 'created' | 'existing'; orderId: string }
  | { kind: 'refused'; reasons: string[] };

/** Place the order for one of this account's stored quotes, once per idempotency key. */
export async function placeOrder(
  db: OnrampDb,
  config: OnrampConfig,
  input: { accountId: string; quoteId: string; idempotencyKey: string }
): Promise<PlaceOutcome> {
  open(config);
  const { accountId, quoteId, idempotencyKey } = input;
  if (!UUID_RE.test(accountId)) throw new ServiceError('bad_account');
  if (!UUID_RE.test(quoteId)) return { kind: 'refused', reasons: ['quote_not_found'] };
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) return { kind: 'refused', reasons: ['bad_idempotency_key'] };

  const quote = await loadQuote(db, accountId, quoteId);
  if (!quote) return { kind: 'refused', reasons: ['quote_not_found'] };

  const [wallet, methods, limits, spent] = await Promise.all([
    loadWallet(db, accountId),
    loadMethods(db, quote.provider, quote.country),
    loadLimits(db, quote.fiat_currency),
    recentSpend(db, accountId, quote.fiat_currency),
  ]);
  const verdict = checkEligibility({
    config,
    provider: quote.provider,
    accountId,
    walletAddress: wallet,
    country: quote.country,
    fiatCurrency: quote.fiat_currency,
    fiatAmountMinor: BigInt(quote.fiat_amount_minor),
    paymentMethod: quote.payment_method,
    asset: quote.asset,
    network: quote.network,
    methods,
    limits,
    spentLast24hMinor: spent.last24hMinor,
    spentLast30dMinor: spent.last30dMinor,
  });
  if (!verdict.eligible) return { kind: 'refused', reasons: verdict.reasons };

  const outcome = await createOrder(db, accountId, quoteId, idempotencyKey);
  if (outcome.kind === 'refused') return { kind: 'refused', reasons: [outcome.reason satisfies CreateRefusal] };
  return outcome;
}

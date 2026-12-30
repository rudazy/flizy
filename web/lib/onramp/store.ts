/**
 * The on-ramp's database reads and writes: the only file in web/lib/onramp
 * that talks to the database. Server only; the caller passes the service
 * client, so this file imports no client and node --test loads it directly
 * with a fake.
 *
 * Amount columns (bigint, numeric) are read cast to text: the database API
 * sends numbers as JSON numbers, which lose precision above 2^53, and crypto
 * base units pass that easily.
 *
 * Creating an order and moving its state go through database functions
 * (20261230130000_fiat_onramp_order_functions.sql), each one transaction: the
 * order and its history row land together, parallel requests for one account
 * are decided one at a time, and limits are checked against every order
 * already made.
 */

import { canMove, isOrderState, type OrderState } from './model.ts';
import { feeTierFromRow, type FeeTier } from './fees.ts';
import type { LimitRow, MethodRow } from './eligibility.ts';
import type { QuoteRow } from './quote.ts';
import type { StoredQuote } from './order.ts';

type DbError = { code?: string; message?: string } | null;
type Result = { data: unknown; error: DbError };
type Query = PromiseLike<Result> & {
  select(cols: string): Query;
  insert(values: Record<string, unknown>): Query;
  eq(col: string, value: unknown): Query;
  limit(n: number): Query;
  single(): PromiseLike<Result>;
  maybeSingle(): PromiseLike<Result>;
};
export type OnrampDb = {
  from: (table: string) => unknown;
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<Result>;
};

/** A database failure. The message is for logs only, never for a response. */
export class StoreError extends Error {
  readonly reason: string;
  constructor(reason: string, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.reason = reason;
  }
}

const UNIQUE_VIOLATION = '23505';

/** Bounds on rows read per call: a configuration larger than this is a mistake, and refused. */
export const MAX_CONFIG_ROWS = 500;

function rows(result: Result, what: string): Record<string, unknown>[] {
  if (result.error) throw new StoreError('db_error', `${what}: ${result.error.message ?? result.error.code ?? 'unknown'}`);
  const list = (result.data ?? []) as Record<string, unknown>[];
  if (!Array.isArray(list)) throw new StoreError('db_error', `${what}: not a list`);
  if (list.length >= MAX_CONFIG_ROWS) throw new StoreError('too_many_rows', what);
  return list;
}

const QUOTE_COLS = [
  'id',
  'account_id',
  'provider',
  'provider_quote_id',
  'payment_method',
  'country',
  'fiat_currency',
  'fiat_amount_minor::text',
  'asset',
  'network',
  'crypto_amount_base::text',
  'crypto_decimals',
  'provider_fee_minor::text',
  'provider_spread_minor::text',
  'flizy_fee_minor::text',
  'network_fee_minor::text',
  'tax_minor::text',
  'total_minor::text',
  'expires_at',
].join(', ');

/** Store a priced quote. A provider quote id seen before is refused (duplicate_quote). */
export async function saveQuote(db: OnrampDb, row: QuoteRow): Promise<StoredQuote> {
  const { data, error } = await (db.from('fiat_onramp_quotes') as Query).insert(row).select(QUOTE_COLS).single();
  if (error?.code === UNIQUE_VIOLATION) throw new StoreError('duplicate_quote');
  if (error || !data) throw new StoreError('db_error', `save quote: ${error?.message ?? 'no row'}`);
  return data as StoredQuote;
}

/** One of this account's quotes, or null. Another account's quote reads as not found. */
export async function loadQuote(db: OnrampDb, accountId: string, quoteId: string): Promise<StoredQuote | null> {
  const { data, error } = await (db.from('fiat_onramp_quotes') as Query).select(QUOTE_COLS).eq('id', quoteId).eq('account_id', accountId).maybeSingle();
  if (error) throw new StoreError('db_error', `load quote: ${error.message ?? error.code}`);
  return (data as StoredQuote | null) ?? null;
}

/** The Flizy fee tiers for one currency, enabled or not (the fee ignores disabled ones). */
export async function loadFeeTiers(db: OnrampDb, fiatCurrency: string): Promise<FeeTier[]> {
  const result = await (db.from('fiat_fee_configs') as Query)
    .select('provider, fiat_currency, min_minor::text, max_minor::text, flizy_fee_bps, flizy_fee_fixed_minor::text, enabled')
    .eq('fiat_currency', fiatCurrency)
    .limit(MAX_CONFIG_ROWS);
  return rows(result, 'fee tiers').map((r) => feeTierFromRow(r as Parameters<typeof feeTierFromRow>[0]));
}

/** What one provider offers in one country. */
export async function loadMethods(db: OnrampDb, provider: string, country: string): Promise<MethodRow[]> {
  const result = await (db.from('fiat_payment_methods') as Query)
    .select('provider, method, country, fiat_currency, asset, network, verification, enabled')
    .eq('provider', provider)
    .eq('country', country)
    .limit(MAX_CONFIG_ROWS);
  return rows(result, 'payment methods').map((r) => ({
    provider: String(r.provider),
    method: String(r.method),
    country: String(r.country),
    fiatCurrency: String(r.fiat_currency),
    asset: String(r.asset),
    network: String(r.network),
    verification: r.verification as MethodRow['verification'],
    enabled: r.enabled === true,
  }));
}

/** Every limit in one currency; eligibility picks the ones that apply to this country and account. */
export async function loadLimits(db: OnrampDb, fiatCurrency: string): Promise<LimitRow[]> {
  const result = await (db.from('fiat_transaction_limits') as Query)
    .select('scope, country, account_id, period, fiat_currency, max_minor::text, enabled')
    .eq('fiat_currency', fiatCurrency)
    .limit(MAX_CONFIG_ROWS);
  return rows(result, 'limits').map((r) => ({
    scope: r.scope as LimitRow['scope'],
    country: (r.country as string | null) ?? null,
    accountId: (r.account_id as string | null) ?? null,
    period: r.period as LimitRow['period'],
    fiatCurrency: String(r.fiat_currency),
    maxMinor: BigInt(String(r.max_minor)),
    enabled: r.enabled === true,
  }));
}

/** What the account bought in the last 24 hours and 30 days, in one currency. */
export async function recentSpend(db: OnrampDb, accountId: string, fiatCurrency: string): Promise<{ last24hMinor: bigint; last30dMinor: bigint }> {
  // The totals arrive as JSON numbers. A total in minor units never nears 2^53
  // (90 trillion dollars), and toBigInt refuses one that does rather than round it.
  const { data, error } = await db.rpc('fiat_onramp_recent_spend', { p_account_id: accountId, p_fiat_currency: fiatCurrency });
  if (error) throw new StoreError('db_error', `recent spend: ${error.message ?? error.code}`);
  const row = (Array.isArray(data) ? data[0] : data) as { last_24h_minor?: unknown; last_30d_minor?: unknown } | undefined;
  if (!row) throw new StoreError('db_error', 'recent spend: no row');
  return { last24hMinor: toBigInt(row.last_24h_minor, 'last_24h_minor'), last30dMinor: toBigInt(row.last_30d_minor, 'last_30d_minor') };
}

/** The account's own Flizy wallet, or null when it has none yet. */
export async function loadWallet(db: OnrampDb, accountId: string): Promise<string | null> {
  const { data, error } = await (db.from('accounts') as Query).select('agent_wallet_address').eq('id', accountId).maybeSingle();
  if (error) throw new StoreError('db_error', `wallet: ${error.message ?? error.code}`);
  const wallet = (data as { agent_wallet_address?: string | null } | null)?.agent_wallet_address;
  return wallet ?? null;
}

export const CREATE_REFUSALS = [
  'quote_not_found',
  'quote_expired',
  'quote_used',
  'provider_disabled',
  'no_wallet',
  'idempotency_key_reused',
  'over_per_order_limit',
  'over_rolling_24h_limit',
  'over_rolling_30d_limit',
] as const;
export type CreateRefusal = (typeof CREATE_REFUSALS)[number];

export type CreateOutcome = { kind: 'created' | 'existing'; orderId: string } | { kind: 'refused'; reason: CreateRefusal };

/**
 * Create the order for a quote, once per idempotency key. A repeat with the
 * same key and quote returns the first order; the same key with another quote
 * is refused.
 */
export async function createOrder(db: OnrampDb, accountId: string, quoteId: string, idempotencyKey: string): Promise<CreateOutcome> {
  const { data, error } = await db.rpc('fiat_onramp_create_order', {
    p_account_id: accountId,
    p_quote_id: quoteId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new StoreError('db_error', `create order: ${error.message ?? error.code}`);
  const row = (Array.isArray(data) ? data[0] : data) as { order_id?: string | null; created?: boolean; refusal?: string | null } | undefined;
  if (!row) throw new StoreError('db_error', 'create order: no row');
  if (row.refusal) {
    if (!(CREATE_REFUSALS as readonly string[]).includes(row.refusal)) throw new StoreError('db_error', `create order: unknown refusal ${row.refusal}`);
    return { kind: 'refused', reason: row.refusal as CreateRefusal };
  }
  if (!row.order_id) throw new StoreError('db_error', 'create order: no order id');
  return { kind: row.created ? 'created' : 'existing', orderId: row.order_id };
}

export type Actor = 'system' | 'provider' | 'admin';

/**
 * Move an order from the state the caller saw to the next. False when the
 * order had already moved on (the caller re-reads and decides again). A move
 * the lifecycle forbids is refused here, before the database sees it.
 */
export async function moveOrder(
  db: OnrampDb,
  orderId: string,
  from: OrderState,
  to: OrderState,
  actor: Actor,
  detail: Record<string, unknown> = {}
): Promise<boolean> {
  if (!isOrderState(from) || !isOrderState(to) || !canMove(from, to)) throw new StoreError('move_not_allowed', `${from} -> ${to}`);
  const { data, error } = await db.rpc('fiat_onramp_move_order', {
    p_order_id: orderId,
    p_from: from,
    p_to: to,
    p_actor: actor,
    p_detail: detail,
  });
  if (error) throw new StoreError('db_error', `move order: ${error.message ?? error.code}`);
  return data === true;
}

function toBigInt(value: unknown, what: string): bigint {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new StoreError('db_error', `${what} is not a whole number`);
}

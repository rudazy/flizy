import type { SupabaseClient } from '@supabase/supabase-js';
import type { PilotInput } from './merchantPilot.ts';

/**
 * The rows the Merchant Mode pilot figures are computed from
 * (web/lib/merchantPilot.ts), read with the service role. Server only.
 * Paying wallets and transaction hashes are read to count distinct payers and
 * to match a payment to its start; the page carries counts only.
 */

const PAGE = 1000;
// Ids per in() filter: a long list would not fit in the request URL.
const IN_CHUNK = 200;

async function all<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message || 'pilot read failed');
    const rows = (data as T[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

async function chunked<T>(ids: string[], query: (chunk: string[]) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await query(ids.slice(i, i + IN_CHUNK));
    if (error) throw new Error(error.message || 'pilot read failed');
    out.push(...((data as T[]) || []));
  }
  return out;
}

export async function loadPilotInput(db: SupabaseClient, now = Date.now()): Promise<PilotInput> {
  const [requests, platforms, gas, referrals, excluded] = await Promise.all([
    all<{ id: string; platform_id: string; chain_id: number | null; state: string; amount: string | null; created_at: string; settled_at: string | null }>((a, b) =>
      db
        .from('api_transactions')
        .select('id, platform_id, chain_id, state, amount, created_at, settled_at')
        .eq('source', 'merchant')
        .order('id')
        .range(a, b)
    ),
    all<{ id: string; account_id: string }>((a, b) => db.from('api_platforms').select('id, account_id').order('id').range(a, b)),
    all<{ merchant_account_id: string | null; chain_id: number | null; status: string; usd_micro: string | number }>((a, b) =>
      db.from('gas_topups').select('merchant_account_id, chain_id, status, usd_micro').eq('purpose', 'merchant').order('id').range(a, b)
    ),
    all<{ merchant_account_id: string; chain_id: number | null }>((a, b) =>
      db.from('merchant_referrals').select('merchant_account_id, chain_id').order('merchant_account_id').range(a, b)
    ),
    all<{ account_id: string }>((a, b) => db.from('metrics_excluded_accounts').select('account_id').order('account_id').range(a, b)),
  ]);

  const receipts = await chunked<{ transaction_id: string; payer: string; units: string | number; tx_hash: string }>(
    requests.map((r) => String(r.id)),
    (chunk) => db.from('api_payment_receipts').select('transaction_id, payer, units, tx_hash').in('transaction_id', chunk)
  );
  const hashes = [...new Set(receipts.map((r) => String(r.tx_hash).toLowerCase()))];
  const starts = await chunked<{ tx_hash: string; created_at: string }>(hashes, (chunk) =>
    db.from('transfers').select('tx_hash, created_at').in('tx_hash', chunk)
  );

  const owner = new Map(platforms.map((p) => [String(p.id), String(p.account_id)]));
  return {
    now,
    requests: requests.map((r) => ({
      id: String(r.id),
      merchant: owner.get(String(r.platform_id)) ?? null,
      chainId: r.chain_id ?? null,
      state: r.state,
      amount: String(r.amount ?? '0'),
      createdAt: r.created_at,
      settledAt: r.settled_at,
    })),
    receipts: receipts.map((r) => ({ transactionId: String(r.transaction_id), payer: String(r.payer), units: String(r.units), txHash: String(r.tx_hash) })),
    starts: starts.map((s) => ({ txHash: String(s.tx_hash), at: s.created_at })),
    gas: gas.map((g) => ({ merchant: g.merchant_account_id, chainId: g.chain_id ?? null, status: g.status, usdMicro: String(g.usd_micro) })),
    referrals: referrals.map((r) => ({ merchant: String(r.merchant_account_id), chainId: r.chain_id ?? null })),
    excluded: excluded.map((e) => String(e.account_id)),
  };
}

/**
 * Merchant Mode pilot figures for the traction dashboard (slice 10). Pure:
 * the rows come from web/lib/merchantPilotData.ts. Every figure is split by
 * network, from the chain each row ran on (its chain_id), never from the
 * chain the deployment runs today.
 *
 *   merchants        businesses that made at least one request
 *   requests         requests made; paid (verified on chain, state
 *                    'confirmed'); the paid rate is paid of made
 *   payersMedian     distinct paying wallets per business with a paid request,
 *                    the median
 *   repeatPayers     wallets that paid the same business two or more times
 *   confirmMedianSec from the start of a payment (the Flizy wallet's transfer
 *                    row) to the request verified as paid (settled_at), the
 *                    median, in seconds. Outside-wallet payments have no
 *                    start time on Flizy and are left out (sample size shown)
 *   activeWeek       of businesses whose week 1, 2 or 4 (counted from their
 *                    first request) has ended, how many made a request in it
 *   referrals        businesses that qualified as referred merchants
 *   gas              sponsored gas paid for customers (merchant budget, sent),
 *                    in micro-USD, and top-ups a merchant cap stopped
 *   falsePaid        requests marked paid whose recorded payments do not cover
 *                    the amount. Must stay 0
 *
 * Without team: requests, referrals and sponsored gas of the test and team
 * accounts (metrics_excluded_accounts) are left out.
 */

/** Chains that are testnets. Any other chain id is counted as mainnet. */
export const TESTNET_CHAIN_IDS: ReadonlySet<number> = new Set([91342]);

export type Network = 'testnet' | 'mainnet';
export const NETWORKS: readonly Network[] = ['testnet', 'mainnet'];

export function networkOf(chainId: number | null | undefined): Network | null {
  if (chainId == null || !Number.isInteger(chainId)) return null;
  return TESTNET_CHAIN_IDS.has(chainId) ? 'testnet' : 'mainnet';
}

export type PilotInput = {
  now: number;
  requests: Array<{ id: string; merchant: string | null; chainId: number | null; state: string; amount: string; createdAt: string; settledAt: string | null }>;
  receipts: Array<{ transactionId: string; payer: string; units: string; txHash: string }>;
  /** Flizy-wallet payment rows by tx hash: when each payment started. */
  starts: Array<{ txHash: string; at: string }>;
  gas: Array<{ merchant: string | null; chainId: number | null; status: string; usdMicro: string }>;
  referrals: Array<{ merchant: string; chainId: number | null }>;
  excluded: string[];
};

export type PilotFigures = {
  merchants: number;
  requests: number;
  paid: number;
  /** Percent, one decimal; null with no requests. */
  paidRate: number | null;
  payersMedian: number | null;
  repeatPayers: number;
  confirmMedianSec: number | null;
  confirmSample: number;
  activeWeek: Record<1 | 2 | 4, { active: number; of: number }>;
  referrals: number;
  gasUsdMicro: string;
  gasCapped: number;
  falsePaid: number;
};

export type PilotResult = { testnet: PilotFigures; mainnet: PilotFigures; unclassified: number };

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function empty(): PilotFigures {
  return {
    merchants: 0,
    requests: 0,
    paid: 0,
    paidRate: null,
    payersMedian: null,
    repeatPayers: 0,
    confirmMedianSec: null,
    confirmSample: 0,
    activeWeek: { 1: { active: 0, of: 0 }, 2: { active: 0, of: 0 }, 4: { active: 0, of: 0 } },
    referrals: 0,
    gasUsdMicro: '0',
    gasCapped: 0,
    falsePaid: 0,
  };
}

export function computePilot(input: PilotInput, opts: { exclude: boolean }): PilotResult {
  const out: PilotResult = { testnet: empty(), mainnet: empty(), unclassified: 0 };
  const dropped = new Set(opts.exclude ? input.excluded : []);
  const keep = (merchant: string | null) => Boolean(merchant) && !dropped.has(merchant as string);

  const receiptsOf = new Map<string, PilotInput['receipts']>();
  for (const r of input.receipts) {
    if (!receiptsOf.has(r.transactionId)) receiptsOf.set(r.transactionId, []);
    receiptsOf.get(r.transactionId)!.push(r);
  }
  const startOf = new Map<string, number>();
  for (const s of input.starts) {
    const t = Date.parse(s.at);
    const h = s.txHash.toLowerCase();
    if (!Number.isNaN(t) && (!startOf.has(h) || t < startOf.get(h)!)) startOf.set(h, t);
  }

  for (const net of NETWORKS) {
    const f = out[net];
    const reqs = input.requests.filter((r) => keep(r.merchant) && networkOf(r.chainId) === net);
    f.requests = reqs.length;
    f.merchants = new Set(reqs.map((r) => r.merchant)).size;
    const paid = reqs.filter((r) => r.state === 'confirmed');
    f.paid = paid.length;
    f.paidRate = reqs.length ? Math.round((paid.length / reqs.length) * 1000) / 10 : null;

    const payersBy = new Map<string, Set<string>>();
    const pairCount = new Map<string, number>();
    const confirmSecs: number[] = [];
    for (const r of paid) {
      const rec = receiptsOf.get(r.id) || [];
      const payers = new Set(rec.map((x) => x.payer.toLowerCase()));
      if (!payersBy.has(r.merchant as string)) payersBy.set(r.merchant as string, new Set());
      for (const p of payers) {
        payersBy.get(r.merchant as string)!.add(p);
        const key = `${r.merchant}|${p}`;
        pairCount.set(key, (pairCount.get(key) || 0) + 1);
      }
      const covered = rec.reduce((sum, x) => sum + BigInt(x.units), 0n);
      if (covered < BigInt(r.amount)) f.falsePaid += 1;
      const starts = rec.map((x) => startOf.get(x.txHash.toLowerCase())).filter((t): t is number => t !== undefined);
      const settled = r.settledAt ? Date.parse(r.settledAt) : NaN;
      if (starts.length && !Number.isNaN(settled)) confirmSecs.push(Math.max(0, (settled - Math.min(...starts)) / 1000));
    }
    f.payersMedian = median([...payersBy.values()].map((s) => s.size));
    f.repeatPayers = [...pairCount.values()].filter((n) => n >= 2).length;
    const m = median(confirmSecs);
    f.confirmMedianSec = m === null ? null : Math.round(m);
    f.confirmSample = confirmSecs.length;

    // Weeks counted from each business's first request on this network.
    const byMerchant = new Map<string, number[]>();
    for (const r of reqs) {
      const t = Date.parse(r.createdAt);
      if (Number.isNaN(t)) continue;
      if (!byMerchant.has(r.merchant as string)) byMerchant.set(r.merchant as string, []);
      byMerchant.get(r.merchant as string)!.push(t);
    }
    for (const times of byMerchant.values()) {
      const first = Math.min(...times);
      for (const k of [1, 2, 4] as const) {
        if (first + k * WEEK_MS > input.now) continue;
        f.activeWeek[k].of += 1;
        const lo = first + (k - 1) * WEEK_MS;
        const hi = first + k * WEEK_MS;
        if (times.some((t) => t >= lo && t < hi)) f.activeWeek[k].active += 1;
      }
    }

    f.referrals = input.referrals.filter((r) => keep(r.merchant) && networkOf(r.chainId) === net).length;
    let gas = 0n;
    for (const g of input.gas) {
      if (!keep(g.merchant) || networkOf(g.chainId) !== net) continue;
      if (g.status === 'sent') gas += BigInt(g.usdMicro);
      if (g.status === 'capped') f.gasCapped += 1;
    }
    f.gasUsdMicro = gas.toString();
  }

  out.unclassified =
    input.requests.filter((r) => keep(r.merchant) && networkOf(r.chainId) === null).length +
    input.gas.filter((g) => keep(g.merchant) && networkOf(g.chainId) === null).length +
    input.referrals.filter((r) => keep(r.merchant) && networkOf(r.chainId) === null).length;
  return out;
}

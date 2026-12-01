/**
 * Whether an account may create its Flizy Pay API platform, and if not, what
 * is missing: its Flizy wallet, which payments are paid into and payouts are
 * sent from. No email is needed: key notices reach the owner by verified email
 * or linked chat (web/lib/ownerNotice.ts). The database is passed in, so tests
 * can drive it.
 */

type DbError = { code?: string; message?: string } | null;
type Query = {
  select(cols: string): Query;
  eq(col: string, value: unknown): Query;
  maybeSingle(): PromiseLike<{ data: unknown; error: DbError }>;
};
export type EligibilityDb = { from: (table: string) => unknown };

export type Eligibility = { ok: true; wallet: string } | { ok: false; needs: 'wallet'; message: string };

export async function platformEligibility(db: EligibilityDb, accountId: string): Promise<Eligibility> {
  const { data, error } = await (db.from('accounts') as Query)
    .select('agent_wallet_address')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw new Error(error.message || 'account read failed');
  const row = data as { agent_wallet_address: string | null } | null;
  const wallet = String(row?.agent_wallet_address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) {
    return { ok: false, needs: 'wallet', message: 'Your Flizy wallet is not ready yet. Try again in a minute.' };
  }
  return { ok: true, wallet };
}

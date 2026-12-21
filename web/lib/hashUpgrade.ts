/**
 * Upgrade a stored v1 PIN or password hash to v2 after a successful check.
 *
 * Compare-and-set: the row is written only if it still holds the hash that
 * was just checked, so a PIN or password changed at the same moment is never
 * overwritten with the old secret. Best effort: any failure is logged with a
 * fixed line and swallowed, so it can never fail the login, PIN check or
 * password check that triggered it. The lockout counters are not touched.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type HashColumn = 'unlock_pin_hash' | 'password_hash';

/** Resolves true when the row was rewritten. Never rejects. */
export async function upgradeStoredHash(
  supabase: SupabaseClient,
  accountId: string,
  column: HashColumn,
  current: string,
  makeNext: () => Promise<string>
): Promise<boolean> {
  try {
    const next = await makeNext();
    const { error } = await supabase
      .from('accounts')
      .update({ [column]: next })
      .eq('id', accountId)
      .eq(column, current);
    if (error) {
      console.warn(`[hash] ${column} upgrade skipped: write refused`);
      return false;
    }
    return true;
  } catch {
    console.warn(`[hash] ${column} upgrade skipped`);
    return false;
  }
}

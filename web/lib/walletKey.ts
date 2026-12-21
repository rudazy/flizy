/**
 * The lookup key for a wallet address, in the form the generated lookup columns
 * hold (accounts.agent_wallet_lc,
 * transfers.to_address_lc). Site mirror of lib/walletKey.js, held equal by
 * test/walletKeyDrift.test.js.
 *
 * The key is the address lowercased, or null for anything that is not an
 * address. Callers check for null and skip the lookup, treating it as no row
 * found, so an empty or invalid value never reaches the database. With a key
 * they match `.eq('<column>_lc', key)`, which the index on the generated
 * column serves. The stored address keeps its casing, so nothing shown changes.
 */
export function walletKey(address: unknown): string | null {
  const value = String(address ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
}

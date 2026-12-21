/**
 * The lookup key for a wallet address, in the form the generated lookup columns
 * hold
 * (accounts.agent_wallet_lc = lower(agent_wallet_address),
 * transfers.to_address_lc = lower(to_address); migration
 * 20261221120000_wallet_lookup_columns.sql).
 *
 * The key is the address lowercased, or null for anything that is not an
 * address (empty, null, wrong length, not hex). Callers check for null and skip
 * the lookup, treating it as no row found, so an empty or invalid value never
 * reaches the database. With a key they match `.eq('<column>_lc', key)`, which
 * the index on the generated column serves. The stored address keeps its
 * original casing, so nothing shown to anyone changes.
 *
 * Mirrored for the site in web/lib/walletKey.ts (test/walletKeyDrift.test.js).
 *
 * @param {unknown} address
 * @returns {string | null}
 */
function walletKey(address) {
  const value = String(address ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
}

module.exports = { walletKey };

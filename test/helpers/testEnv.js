/**
 * Settings lib/config.js requires at load, for tests that load it without
 * setting them. Under node --test the root .env is not read
 * (lib/prodEnvGuard.js), so these are made up: an address nothing listens on,
 * a key that holds nothing, and secrets that unlock nothing. Only what is not
 * set already is filled in, so a test that sets its own value keeps it.
 *
 * Require it first, before anything that loads lib/config.js.
 */

const FAKE = {
  SUPABASE_URL: 'http://127.0.0.1:9',
  SUPABASE_KEY: 'test-only-supabase-key',
  GIWA_RPC: 'http://127.0.0.1:9',
  // A well-known throwaway key (all 0x11 bytes): valid in shape, never funded.
  PRIVATE_KEY: '0x' + '11'.repeat(32),
  WALLET_DERIVATION_SECRET: 'test-only-wallet-derivation-secret',
};

for (const [key, value] of Object.entries(FAKE)) {
  if (!process.env[key]) process.env[key] = value;
}

module.exports = { FAKE };

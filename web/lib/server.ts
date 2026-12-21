import path from 'path';
import { createRequire } from 'module';
import { config as loadEnv } from 'dotenv';

// Under node --test the env files are not read unless FLIZY_ALLOW_PROD_ENV=1
// (lib/prodEnvGuard.js). The root .env holds production values, so outside
// tests it is read only with that flag too: a local next dev or next build
// never picks it up by accident. On Vercel no .env file exists.
const skipEnvFiles = Boolean(process.env.NODE_TEST_CONTEXT) && String(process.env.FLIZY_ALLOW_PROD_ENV ?? '').trim() !== '1';
const readRootEnv = String(process.env.FLIZY_ALLOW_PROD_ENV ?? '').trim() === '1';
if (!skipEnvFiles) {
  if (readRootEnv) loadEnv({ path: path.join(process.cwd(), '..', '.env') });
  loadEnv({ path: path.join(process.cwd(), '.env') });
}

const require = createRequire(import.meta.url);
const rootLib = path.join(process.cwd(), '..', 'lib');

export function flizyRequire(name: string) {
  return require(path.join(rootLib, name));
}

export type AccountRow = {
  id: string;
  email?: string | null;
  display_name?: string | null;
  agent_wallet_address?: string | null;
  unlock_pin_hash?: string | null;
  is_admin?: boolean;
  balance_eth?: number | string;
};

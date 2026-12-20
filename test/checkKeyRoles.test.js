const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { report, envFileArg } = require('../scripts/check-key-roles');
const { ROOT_ENV } = require('../lib/prodEnvGuard');

const k = (byte) => `0x${byte.repeat(32)}`;

describe('scripts/check-key-roles.js', () => {
  it('reports all distinct for separate keys, and names unset roles', () => {
    const { lines, ok } = report({ PRIVATE_KEY: k('11'), ESCROW_PRIVATE_KEY: k('22'), CUSTODY_RELAYER_KEY: k('33') });
    assert.equal(ok, true);
    assert.ok(lines.includes('All distinct: no two roles share a key.'));
    assert.ok(lines.includes('Not set or not a key: API_RELAYER_KEY, GAS_TOPUP_PRIVATE_KEY, FAUCET_PRIVATE_KEY'));
  });

  it('names every colliding pair and fails', () => {
    const { lines, ok } = report({ PRIVATE_KEY: k('11'), ESCROW_PRIVATE_KEY: k('22'), API_RELAYER_KEY: k('11'), FAUCET_PRIVATE_KEY: k('22') });
    assert.equal(ok, false);
    assert.ok(lines.includes('SHARED KEY: PRIVATE_KEY and API_RELAYER_KEY'));
    assert.ok(lines.includes('SHARED KEY: ESCROW_PRIVATE_KEY and FAUCET_PRIVATE_KEY'));
  });

  it('says when the escrow key is derived', () => {
    const { lines } = report({ PRIVATE_KEY: k('11') });
    assert.ok(lines.some((l) => /ESCROW_PRIVATE_KEY is not set: the escrow key is derived from PRIVATE_KEY/.test(l)));
  });

  it('never prints a value', () => {
    const env = { PRIVATE_KEY: k('ab'), ESCROW_PRIVATE_KEY: k('ab'), GAS_TOPUP_PRIVATE_KEY: k('cd') };
    const text = report(env).lines.join('\n').toLowerCase();
    assert.ok(!text.includes('abab'));
    assert.ok(!text.includes('cdcd'));
  });

  it('reads the root .env by default, and another file only when named', () => {
    assert.equal(envFileArg([]), ROOT_ENV);
    assert.equal(envFileArg(['--env-file', 'x.env']), path.resolve('x.env'));
    assert.throws(() => envFileArg(['--env-file']), /--env-file needs a path/);
  });
});

/**
 * Wallet lookups match the generated lowercase columns exactly
 * (accounts.agent_wallet_lc, transfers.to_address_lc; migration
 * 20261221120000_wallet_lookup_columns.sql) instead of a case-insensitive
 * match on the raw column, so an index serves them. The stored addresses keep
 * their casing, so nothing shown changes. walletKey returns null for anything
 * that is not an address, and every caller skips the lookup on null, so an
 * empty or invalid value never reaches the database.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');

const { createFakeSupabase } = require('./helpers/fakeSupabase');
const { walletKey } = require('../lib/walletKey');

// A checksummed address, as accounts and transfers store them today.
const CHECKSUMMED = ethers.getAddress('0x52908400098527886e0f7030069857d2e4169ee7');
const SPELLINGS = [CHECKSUMMED, CHECKSUMMED.toLowerCase(), `0x${CHECKSUMMED.slice(2).toUpperCase()}`, `  ${CHECKSUMMED}  `];
const INVALID = [undefined, null, '', '   ', 'not-an-address', '0x', '0x1234', `0x${'a'.repeat(39)}`, `0x${'a'.repeat(41)}`, `0x${'g'.repeat(40)}`, 'a'.repeat(42), 12345, {}];

describe('walletKey', () => {
  it('trims and lowercases, so every spelling of one address is one key', () => {
    const keys = new Set(SPELLINGS.map(walletKey));
    assert.deepEqual([...keys], [CHECKSUMMED.toLowerCase()]);
  });

  it('returns null for empty, missing or invalid input', () => {
    for (const bad of INVALID) assert.equal(walletKey(bad), null, String(bad));
  });
});

describe('accounts.agent_wallet_lc', () => {
  it('a mixed-case stored wallet is found by any spelling, and the stored value is untouched', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: 'acc-1', agent_wallet_address: CHECKSUMMED, username: 'ada' }] });
    for (const spelling of SPELLINGS) {
      const key = walletKey(spelling);
      const { data, error } = await fake.client.from('accounts').select('id').eq('agent_wallet_lc', key).maybeSingle();
      assert.equal(error, null);
      assert.equal(data && data.id, 'acc-1', spelling);
    }
    // Display reads the original column, still checksummed.
    assert.equal(fake.db.tables.accounts[0].agent_wallet_address, CHECKSUMMED);
  });

  it('a write that sets the generated column is refused, as Postgres refuses it', async () => {
    const fake = createFakeSupabase({ accounts: [{ id: 'acc-1', agent_wallet_address: CHECKSUMMED }] });
    const { error } = await fake.client.from('accounts').update({ agent_wallet_lc: 'x' }).eq('id', 'acc-1');
    assert.match(error.message, /cannot insert a non-DEFAULT value into column "agent_wallet_lc"/);
  });
});

describe('transfers.to_address_lc, through the merchant received list', () => {
  it('finds payments to a mixed-case stored address by any spelling', async () => {
    const M = await import('../web/lib/merchant.ts');
    const now = Date.parse('2026-12-21T12:00:00Z');
    const seed = () =>
      createFakeSupabase({
        transfers: [
          { id: 't1', account_id: 'payer-1', to_address: CHECKSUMMED, status: 'confirmed', kind: 'transfer', amount_eth: '0.1', asset: 'ETH', created_at: '2026-12-20T10:00:00Z' },
          { id: 't2', account_id: 'payer-2', to_address: '0x0000000000000000000000000000000000000001', status: 'confirmed', kind: 'transfer', amount_eth: '0.2', asset: 'ETH', created_at: '2026-12-20T11:00:00Z' },
        ],
        accounts: [],
      });
    for (const spelling of [CHECKSUMMED, CHECKSUMMED.toLowerCase(), `0x${CHECKSUMMED.slice(2).toUpperCase()}`]) {
      const { payments } = await M.loadReceived(spelling, 30, seed().client, now);
      assert.deepEqual(payments.map((p) => p.id), ['t1'], spelling);
    }
  });
});

describe('an invalid address never reaches the database', () => {
  /** A client that records every filter on a generated column, and every table touched. */
  function spy() {
    const calls = [];
    const tables = [];
    const chain = {
      select() { return chain; },
      eq(col, value) { if (/_lc$/.test(col)) calls.push([col, value]); return chain; },
      gte() { return chain; },
      in() { return chain; },
      order() { return chain; },
      limit() { return Promise.resolve({ data: [], error: null }); },
      maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    };
    return { calls, tables, client: { from(t) { tables.push(t); return chain; } } };
  }

  it('the merchant received list makes no lookup for an empty or invalid address', async () => {
    const M = await import('../web/lib/merchant.ts');
    for (const bad of ['', '   ', 'nope', '0x1234', `0x${'g'.repeat(40)}`]) {
      const s = spy();
      const out = await M.loadReceived(bad, 30, s.client, Date.parse('2026-12-21T12:00:00Z'));
      assert.deepEqual(out, { payments: [], truncated: false });
      assert.deepEqual(s.calls, [], `no lookup for ${JSON.stringify(bad)}`);
      assert.deepEqual(s.tables, [], 'no table touched at all');
    }
  });

  it('the pay history check makes no lookup for an empty or invalid address, on both sides', async () => {
    const site = await import('../web/lib/payCode.ts');
    const bot = require('../lib/payCode');
    for (const bad of ['', 'nope', null, '0x1234']) {
      for (const [side, fn] of [['site', site.hasPaidMerchantBefore], ['bot', bot.hasPaidMerchantBefore]]) {
        const s = spy();
        assert.equal(await fn(s.client, 'acc-1', bad), false, `${side} ${JSON.stringify(bad)}`);
        assert.deepEqual(s.tables, [], `${side}: no query for ${JSON.stringify(bad)}`);
      }
    }
  });

  it('with a valid address the same checks do look it up, by its lowercase key', async () => {
    const site = await import('../web/lib/payCode.ts');
    const s = spy();
    await site.hasPaidMerchantBefore(s.client, 'acc-1', CHECKSUMMED);
    assert.deepEqual(s.calls, [['to_address_lc', CHECKSUMMED.toLowerCase()]]);
  });
});

describe('no case-insensitive wallet lookup is left', () => {
  const ROOT = path.join(__dirname, '..');
  function files(dir, exts) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return ['node_modules', 'generated', '.next'].includes(e.name) ? [] : files(rel, exts);
      return exts.some((x) => e.name.endsWith(x)) ? [rel] : [];
    });
  }
  const sources = [...files('lib', ['.js']), ...files('web/lib', ['.ts']), ...files('web/app', ['.ts', '.tsx']), 'index.js', 'telegram.js', 'discord-bot.js'];
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

  it('nothing uses ilike on agent_wallet_address or to_address', () => {
    for (const rel of sources) {
      assert.doesNotMatch(read(rel), /\.ilike\(\s*['"](agent_wallet_address|to_address)['"]/, rel);
    }
  });

  /**
   * The lookups in one source file that are not safe, as messages. A lookup is
   * safe when it passes a variable holding a walletKey result that is checked
   * for null before the query: `if (!key`, `!key ||`, `|| !key`, `if (key) {`,
   * or `key ?`. Passing walletKey(...) straight into .eq() is never safe.
   */
  function unsafeLookups(src) {
    const problems = [];
    if (/\.eq\(\s*'(agent_wallet_lc|to_address_lc)',\s*walletKey\(/.test(src)) problems.push('walletKey(...) passed straight into .eq()');
    let count = 0;
    for (const m of src.matchAll(/\.eq\(\s*'(agent_wallet_lc|to_address_lc)',\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
      count += 1;
      const key = m[2];
      // Within the same function: the scan route reuses one key across two queries.
      const before = src.slice(Math.max(0, m.index - 2500), m.index);
      if (!before.includes(`const ${key} = walletKey(`)) {
        problems.push(`${key} does not come from walletKey`);
        continue;
      }
      const guards = [
        new RegExp(`if \\(!${key}\\b`),
        new RegExp(`!${key} \\|\\|`),
        new RegExp(`\\|\\| !${key}\\b`),
        new RegExp(`if \\(${key}\\) \\{`),
        new RegExp(`\\b${key}\\s*\\n?\\s*\\? `),
      ];
      if (!guards.some((g) => g.test(before))) problems.push(`${key} is not checked for null before .eq()`);
    }
    return { problems, count };
  }

  it('the safety check itself rejects an unguarded lookup and accepts each guard form', () => {
    const q = ".eq('agent_wallet_lc', k)";
    assert.deepEqual(unsafeLookups(`const k = walletKey(x);\nconst r = await db.from('accounts').select('id')${q};`).problems, ['k is not checked for null before .eq()']);
    assert.deepEqual(unsafeLookups(`const r = await db.from('accounts').select('id').eq('agent_wallet_lc', walletKey(x));`).problems, ['walletKey(...) passed straight into .eq()']);
    assert.deepEqual(unsafeLookups(`const k = x.toLowerCase();\nif (!k) return;\nawait db${q};`).problems, ['k does not come from walletKey']);
    for (const guard of ['if (!k) return;', 'if (!a || !k) return;', 'if (!k || !a) return;', 'if (k) {', 'const r = k\n  ? await db']) {
      assert.deepEqual(unsafeLookups(`const k = walletKey(x);\n${guard}\nawait db${q};`).problems, [], guard);
    }
  });

  it('every lookup passes a walletKey result that is checked for null first', () => {
    let found = 0;
    for (const rel of sources) {
      const { problems, count } = unsafeLookups(read(rel));
      found += count;
      assert.deepEqual(problems, [], rel);
    }
    assert.equal(found, 25, 'the 25 lookups from the inventory: 11 in the bots, 14 on the site');
  });
});

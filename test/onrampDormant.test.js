/**
 * The fiat on-ramp is dormant: nothing about it can be reached or seen.
 *
 * What is pinned: the switches default off, and production calls, deposits,
 * screens and chat commands are off in code whatever the environment says;
 * every /api/onramp/* method, webhooks included, answers a bare 404 and does
 * no work (no fetch, no request body read) with the module off, and is still a
 * 404 with it on while nothing is built; any future route under
 * app/api/onramp/ opens with the gate; nothing users can see mentions the
 * module (screens, the browser's feature flags, translations, the bots, the
 * docs, public files); the migration keeps records only (no balance or ledger
 * accounts, no withdrawals), defaults every fee to 0, and locks its tables to
 * the server.
 *
 * Run: node --test test/onrampDormant.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const WEB = pathToFileURL(path.join(ROOT, 'web') + path.sep).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// Next resolves extensionless relative imports inside web/; plain node does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || '';
    if (parent.startsWith(WEB) && specifier.startsWith('.') && !path.extname(specifier)) {
      const candidate = new URL(`${specifier}.ts`, parent);
      if (fs.existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const MIGRATION = 'supabase/migrations/20261230120000_fiat_onramp_foundation.sql';
const ROUTE_DIR = 'web/app/api/onramp';
const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];

function files(dir, out = []) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.next' || e.name === 'generated') continue;
      files(rel, out);
    } else out.push(rel);
  }
  return out;
}

let config;
let gate;
let route;
const savedEnv = { module: process.env.FIAT_ONRAMP_MODULE, sandbox: process.env.FIAT_ONRAMP_SANDBOX };

before(async () => {
  config = await import('../web/lib/onramp/config.ts');
  gate = await import('../web/lib/onramp/gate.ts');
  route = await import('../web/app/api/onramp/[...path]/route.ts');
});

after(() => {
  for (const [k, v] of [['FIAT_ONRAMP_MODULE', savedEnv.module], ['FIAT_ONRAMP_SANDBOX', savedEnv.sandbox]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('the switches', () => {
  it('are off unless set to "on"', () => {
    const c = config.onrampConfig({});
    assert.deepEqual(c, {
      moduleEnabled: false,
      providerSandboxEnabled: false,
      productionProviderEnabled: false,
      uiVisible: false,
      depositsEnabled: false,
      chatCommandsEnabled: false,
    });
    for (const value of ['true', '1', 'yes', 'ON ', ' On']) {
      // Only the word "on" (any case, trimmed) turns the module on.
      assert.equal(config.onrampConfig({ FIAT_ONRAMP_MODULE: value }).moduleEnabled, value.trim().toLowerCase() === 'on', value);
    }
  });

  it('the sandbox needs the module on', () => {
    assert.equal(config.onrampConfig({ FIAT_ONRAMP_SANDBOX: 'on' }).providerSandboxEnabled, false);
    assert.equal(config.onrampConfig({ FIAT_ONRAMP_MODULE: 'on', FIAT_ONRAMP_SANDBOX: 'on' }).providerSandboxEnabled, true);
  });

  it('no environment variable turns on production, deposits, a screen or a chat command', () => {
    const everything = {
      FIAT_ONRAMP_MODULE: 'on',
      FIAT_ONRAMP_SANDBOX: 'on',
      FIAT_ONRAMP_PRODUCTION: 'on',
      FIAT_ONRAMP_PRODUCTION_PROVIDER: 'on',
      FIAT_ONRAMP_UI: 'on',
      FIAT_ONRAMP_DEPOSITS: 'on',
      FIAT_ONRAMP_CHAT: 'on',
      FIAT_ONRAMP_WITHDRAWALS: 'on',
    };
    const c = config.onrampConfig(everything);
    assert.equal(c.productionProviderEnabled, false);
    assert.equal(c.uiVisible, false);
    assert.equal(c.depositsEnabled, false);
    assert.equal(c.chatCommandsEnabled, false);
    assert.ok(!('withdrawalsEnabled' in c), 'there are no withdrawals in this module');
  });
});

describe('every /api/onramp/* path is a 404 that does no work', () => {
  async function callAll(env) {
    process.env.FIAT_ONRAMP_MODULE = env;
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = async () => {
      fetched += 1;
      throw new Error('no network call is allowed');
    };
    const out = [];
    try {
      for (const method of METHODS) {
        assert.equal(typeof route[method], 'function', `${method} is handled`);
        const req = new Request('https://flizy.test/api/onramp/webhooks/transak', {
          method: method === 'HEAD' || method === 'GET' || method === 'OPTIONS' ? method : method,
          headers: { 'content-type': 'application/json', 'x-signature': 'anything' },
          ...(method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? {} : { body: JSON.stringify({ eventID: 'e1', data: 'jwt' }) }),
        });
        const res = await route[method](req, { params: Promise.resolve({ path: ['webhooks', 'transak'] }) });
        out.push({ method, status: res.status, body: await res.text(), bodyUsed: req.bodyUsed, cache: res.headers.get('cache-control') });
      }
    } finally {
      globalThis.fetch = realFetch;
    }
    return { out, fetched };
  }

  it('module off (the default): 404, empty, the request untouched, no network', async () => {
    const { out, fetched } = await callAll('');
    for (const r of out) {
      assert.equal(r.status, 404, r.method);
      assert.equal(r.body, '', r.method);
      assert.equal(r.bodyUsed, false, `${r.method} did not read the body`);
      assert.equal(r.cache, 'no-store', r.method);
    }
    assert.equal(fetched, 0);
  });

  it('module on: still 404, because nothing is built behind it yet', async () => {
    const { out, fetched } = await callAll('on');
    for (const r of out) assert.equal(r.status, 404, r.method);
    assert.equal(fetched, 0);
  });

  it('the gate is a bare 404 while the module is off, and steps aside when it is on', async () => {
    const res = gate.onrampClosed({});
    assert.equal(res.status, 404);
    assert.equal(await res.text(), '');
    assert.equal(gate.onrampClosed({ FIAT_ONRAMP_MODULE: 'on' }), null);
  });

  it('the catch-all route imports nothing but the gate', () => {
    const src = read(`${ROUTE_DIR}/[...path]/route.ts`);
    const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    assert.deepEqual(imports, ['../../../../lib/onramp/gate']);
  });

  it('every route under app/api/onramp/ opens each handler with the gate', () => {
    const routes = files(ROUTE_DIR).filter((f) => f.endsWith('route.ts'));
    assert.ok(routes.length >= 1);
    for (const f of routes) {
      const src = read(f);
      assert.match(src, /import \{[^}]*onrampClosed[^}]*\} from '[^']*lib\/onramp\/gate'/, f);
      for (const m of src.matchAll(/export (?:async )?function (GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\n([^\n]*)/g)) {
        const first = m[2].trim();
        const opens = /^return (?:closed\(\)|onrampClosed\(\) \?\? )/.test(first) || /^const closed = onrampClosed\(\);/.test(first);
        assert.ok(opens, `${f} ${m[1]} must open with the gate, found: ${first}`);
      }
    }
  });
});

describe('nothing users can see mentions it', () => {
  const MENTION = /onramp|on-ramp|on_ramp|fiat[ _-]?deposit|FIAT_ONRAMP|fiat_onramp/i;
  const ALLOWED = new Set([`${ROUTE_DIR}/[...path]/route.ts`]);
  const PLACES = [
    'web/components',
    'web/app',
    'web/lib/i18n',
    'web/public',
    'lib',
    'docs-site',
    'index.js',
    'telegram.js',
    'discord-bot.js',
  ];

  it('no screen, translation, bot file, doc or public file names it', () => {
    const hits = [];
    for (const place of PLACES) {
      const list = fs.existsSync(path.join(ROOT, place)) && fs.statSync(path.join(ROOT, place)).isFile() ? [place] : files(place);
      for (const f of list) {
        if (ALLOWED.has(f) || !/\.(tsx?|jsx?|mjs|cjs|json|mdx?|txt|xml|html|css)$/.test(f)) continue;
        if (MENTION.test(read(f))) hits.push(f);
      }
    }
    assert.deepEqual(hits, []);
  });

  it('it is not among the feature flags the browser receives', () => {
    assert.doesNotMatch(read('web/lib/features.ts'), MENTION);
    assert.doesNotMatch(read('lib/features.js'), MENTION);
    assert.doesNotMatch(read('web/components/FeaturesProvider.tsx'), MENTION);
  });

  it('only server code reads the switches', () => {
    const readers = [...files('web/app'), ...files('web/components'), ...files('web/lib')]
      .filter((f) => /\.(tsx?|jsx?)$/.test(f) && /lib\/onramp\/|from '\.\/config(\.ts)?'/.test(read(f)) && !f.startsWith('web/lib/onramp/'));
    assert.deepEqual(readers, [`${ROUTE_DIR}/[...path]/route.ts`]);
    for (const f of [...files('web/lib/onramp'), `${ROUTE_DIR}/[...path]/route.ts`]) {
      assert.doesNotMatch(read(f), /^['"]use client['"]/m, `${f} is server code`);
    }
  });
});

describe('the migration', () => {
  const sql = read(MIGRATION);
  const TABLES = [
    'fiat_provider_configs',
    'fiat_payment_methods',
    'fiat_fee_configs',
    'fiat_transaction_limits',
    'fiat_onramp_quotes',
    'fiat_onramp_orders',
    'fiat_order_events',
    'fiat_provider_events',
    'fiat_compliance_checks',
    'fiat_reconciliation_records',
    'fiat_refund_records',
  ];

  it('creates exactly the record tables, and no balance, ledger or withdrawal table', () => {
    const created = [...sql.matchAll(/create table if not exists public\.([a-z_]+)/g)].map((m) => m[1]);
    assert.deepEqual(created, TABLES);
    assert.doesNotMatch(sql, /create table[^(]*(ledger|balance|withdraw|payout|trading)/i);
  });

  it('locks every table to the server: RLS on, no policy, nothing for anon or authenticated', () => {
    for (const t of TABLES) {
      assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security;`), t);
      assert.match(sql, new RegExp(`revoke all on public\\.${t} from anon, authenticated;`), t);
    }
    assert.doesNotMatch(sql, /create policy/i);
  });

  it('defaults every fee to 0', () => {
    assert.match(sql, /flizy_fee_bps integer not null default 0 check \(flizy_fee_bps between 0 and 10000\)/);
    assert.match(sql, /flizy_fee_fixed_minor bigint not null default 0/);
    const flizyFees = [...sql.matchAll(/flizy_fee_minor bigint not null default 0/g)];
    assert.equal(flizyFees.length, 2, 'the quote and the order both default the Flizy fee to 0');
    assert.match(sql, /column_default is distinct from '0'/, 'the post-condition checks the fee defaults');
  });

  it('keeps fiat in whole minor units and crypto in base units, never floats', () => {
    assert.doesNotMatch(sql, /\b(real|double precision|float)\b/i);
    assert.match(sql, /fiat_amount_minor bigint not null check \(fiat_amount_minor > 0\)/);
    assert.match(sql, /crypto_amount_base numeric\(78, 0\) not null/);
  });

  it('lands each provider order and webhook once, and each delivery transaction on one order once', () => {
    assert.match(sql, /unique \(provider, provider_order_id\)/);
    assert.match(sql, /unique \(account_id, idempotency_key\)/);
    assert.match(sql, /unique \(provider, provider_event_id\)/);
    assert.match(sql, /create unique index if not exists fiat_reconciliation_records_matched_tx_idx\n\s+on public\.fiat_reconciliation_records \(tx_hash\) where result = 'matched';/);
  });

  it('protects order amounts, the lifecycle, the destination and the history in the database', () => {
    assert.match(sql, /raise exception 'fiat_onramp_orders amounts, fees and parties never change/);
    assert.match(sql, /not public\.fiat_onramp_transition_allowed\(old\.state, new\.state\)/);
    assert.match(sql, /lower\(new\.destination_address\) <> own/);
    for (const trg of ['fiat_order_events_append_only', 'fiat_provider_events_append_only', 'fiat_reconciliation_records_append_only']) {
      assert.match(sql, new RegExp(`create trigger ${trg}\\n\\s+before update or delete`), trg);
    }
    // Funds are never available straight from an authorised card payment.
    const allowed = /when 'payment_authorised' then to_state in \(([^)]+)\)/.exec(sql)[1];
    assert.doesNotMatch(allowed, /'available'|'delivered_reconciled'/);
  });

  it('never gives two objects the same name, counting the names Postgres generates', () => {
    // Postgres names an unnamed column check table_column_check, a unique key
    // table_cols_key, a foreign key table_column_fkey and a primary key
    // table_pkey. A named constraint that repeats one of those fails the whole
    // script ("already exists"), as fiat_transaction_limits_scope_check once did.
    const names = [];
    for (const m of sql.matchAll(/create table if not exists public\.([a-z_]+) \(([\s\S]*?)\n\);/g)) {
      const [, table, body] = m;
      names.push(`${table}_pkey`);
      for (const line of body.split('\n').map((l) => l.trim())) {
        const named = /^constraint ([a-z_]+)/.exec(line);
        if (named) {
          names.push(named[1]);
          continue;
        }
        const uq = /^unique \(([^)]+)\)/.exec(line);
        if (uq) {
          names.push(`${table}_${uq[1].split(',').map((s) => s.trim()).join('_')}_key`);
          continue;
        }
        const col = /^([a-z_0-9]+) [a-z]/.exec(line);
        if (!col || /^(check|primary)\b/.test(line)) continue;
        const checks = (line.match(/\bcheck \(/g) || []).length;
        for (let i = 0; i < checks; i += 1) names.push(`${table}_${col[1]}_check${i ? i : ''}`);
        if (/\bunique\b/.test(line)) names.push(`${table}_${col[1]}_key`);
        if (/\breferences\b/.test(line)) names.push(`${table}_${col[1]}_fkey`);
      }
    }
    for (const m of sql.matchAll(/create (?:unique )?index if not exists ([a-z_]+)/g)) names.push(m[1]);
    for (const m of sql.matchAll(/create or replace function public\.([a-z_]+)/g)) names.push(m[1]);
    assert.ok(names.length > 100, `found ${names.length} names`);
    const dups = names.filter((n, i) => names.indexOf(n) !== i);
    assert.deepEqual(dups, []);
  });

  it('guards each history table without reading columns it does not have', () => {
    const shared = /create or replace function public\.fiat_append_only\(\)[\s\S]*?\n\$\$;/.exec(sql)[0];
    assert.doesNotMatch(shared, /\b(old|new)\./, 'the shared guard reads no column');
    assert.match(sql, /before update or delete on public\.fiat_provider_events\n\s+for each row execute function public\.fiat_provider_events_guard\(\);/);
  });

  it('is safe to run twice and checks itself', () => {
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    assert.match(sql, /raise exception 'post-condition:/);
    assert.equal((sql.match(/create trigger /g) || []).length, (sql.match(/drop trigger if exists /g) || []).length);
    assert.doesNotMatch(sql, /[^\x00-\x7F]/, 'plain ASCII');
  });
});

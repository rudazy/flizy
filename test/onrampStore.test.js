/**
 * The on-ramp's database layer and funding backend, against a fake database,
 * plus static checks on the order-functions migration.
 *
 * What is pinned: amounts are read as exact text, never JSON numbers; a quote
 * is stored with every line and a repeated provider quote is refused; another
 * account's quote reads as not found; placing an order refuses with the module
 * off, checks eligibility before the database is asked, and maps every
 * database refusal; a state move the lifecycle forbids never reaches the
 * database; the migration creates the order under a per-account lock, writes
 * the history row in the same transaction, and is executable by the service
 * role only.
 *
 * Run: node --test test/onrampStore.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const MIGRATION = 'supabase/migrations/20261230130000_fiat_onramp_order_functions.sql';

let S, V, C;
before(async () => {
  S = await import('../web/lib/onramp/store.ts');
  V = await import('../web/lib/onramp/service.ts');
  C = await import('../web/lib/onramp/config.ts');
});

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const QUOTE_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const WALLET = '0x' + 'ab'.repeat(20);
const NOW = new Date('2027-01-05T12:00:00Z');

/**
 * A fake service client. Each table answers from `tables[name]` (a function of
 * the recorded call), each function from `rpcs[name]`; every call is recorded.
 */
function fakeDb({ tables = {}, rpcs = {} } = {}) {
  const calls = [];
  const db = {
    calls,
    from(table) {
      const call = { table, ops: [] };
      calls.push(call);
      const answer = () => (tables[table] ? tables[table](call) : { data: [], error: null });
      const q = {
        select(cols) { call.ops.push(['select', cols]); return q; },
        insert(values) { call.ops.push(['insert', values]); return q; },
        eq(col, value) { call.ops.push(['eq', col, value]); return q; },
        limit(n) { call.ops.push(['limit', n]); return q; },
        single() { call.ops.push(['single']); return Promise.resolve(answer()); },
        maybeSingle() { call.ops.push(['maybeSingle']); return Promise.resolve(answer()); },
        then(ok, bad) { return Promise.resolve(answer()).then(ok, bad); },
      };
      return q;
    },
    rpc(fn, args) {
      calls.push({ rpc: fn, args });
      return Promise.resolve(rpcs[fn] ? rpcs[fn](args) : { data: null, error: { message: `no fake for ${fn}` } });
    },
  };
  return db;
}

const storedQuote = (over = {}) => ({
  id: QUOTE_ID, account_id: ACCOUNT, provider: 'transak', provider_quote_id: 'q-1', payment_method: 'card_visa',
  country: 'GB', fiat_currency: 'GBP', fiat_amount_minor: '5000', asset: 'ETH', network: 'giwa',
  crypto_amount_base: '12345678901234567', crypto_decimals: 18, provider_fee_minor: '199', provider_spread_minor: '50',
  flizy_fee_minor: '0', network_fee_minor: '10', tax_minor: '0', total_minor: '5000',
  expires_at: new Date(NOW.getTime() + 5 * 60_000).toISOString(), ...over,
});

const providerQuote = (over = {}) => ({
  provider: 'transak', providerQuoteId: 'q-1', paymentMethod: 'card_visa', country: 'GB', fiatCurrency: 'GBP',
  fiatAmountMinor: 5000n, asset: 'ETH', network: 'giwa', cryptoAmountBase: 12345678901234567n, cryptoDecimals: 18,
  providerFeeMinor: 199n, providerSpreadMinor: 50n, networkFeeMinor: 10n, taxMinor: 0n,
  expiresAt: new Date(NOW.getTime() + 5 * 60_000), ...over,
});

const methodRow = (over = {}) => ({
  provider: 'transak', method: 'card_visa', country: 'GB', fiat_currency: 'GBP', asset: 'ETH', network: 'giwa',
  verification: 'provider_kyc', enabled: true, ...over,
});

/** A database where everything about one good order is in place. */
function readyDb(over = {}) {
  return fakeDb({
    tables: {
      fiat_onramp_quotes: () => ({ data: storedQuote(), error: null }),
      accounts: () => ({ data: { agent_wallet_address: WALLET }, error: null }),
      fiat_payment_methods: () => ({ data: [methodRow()], error: null }),
      fiat_transaction_limits: () => ({ data: [], error: null }),
      fiat_fee_configs: () => ({ data: [], error: null }),
      ...over.tables,
    },
    rpcs: {
      fiat_onramp_recent_spend: () => ({ data: [{ last_24h_minor: 0, last_30d_minor: 0 }], error: null }),
      fiat_onramp_create_order: () => ({ data: [{ order_id: ORDER_ID, created: true, refusal: null }], error: null }),
      ...over.rpcs,
    },
  });
}

const on = () => C.onrampConfig({ FIAT_ONRAMP_MODULE: 'on' });
const off = () => C.onrampConfig({});

describe('the store', () => {
  it('reads every amount as exact text, never as a JSON number', async () => {
    const db = readyDb();
    await S.loadQuote(db, ACCOUNT, QUOTE_ID);
    const cols = db.calls[0].ops.find((o) => o[0] === 'select')[1];
    for (const c of ['fiat_amount_minor', 'crypto_amount_base', 'provider_fee_minor', 'provider_spread_minor', 'flizy_fee_minor', 'network_fee_minor', 'tax_minor', 'total_minor']) {
      assert.match(cols, new RegExp(`\\b${c}::text\\b`), c);
    }
    const src = read('web/lib/onramp/store.ts');
    for (const m of src.matchAll(/'([a-z_]+_(?:minor|base))'/g)) assert.fail(`${m[1]} is read without ::text`);
  });

  it("scopes a quote to its own account, so another account's reads as not found", async () => {
    const db = fakeDb({ tables: { fiat_onramp_quotes: () => ({ data: null, error: null }) } });
    assert.equal(await S.loadQuote(db, ACCOUNT, QUOTE_ID), null);
    assert.deepEqual(db.calls[0].ops.filter((o) => o[0] === 'eq'), [['eq', 'id', QUOTE_ID], ['eq', 'account_id', ACCOUNT]]);
  });

  it('stores a quote, and refuses a provider quote it has seen before', async () => {
    const row = { ...storedQuote(), id: undefined };
    const ok = fakeDb({ tables: { fiat_onramp_quotes: () => ({ data: storedQuote(), error: null }) } });
    assert.equal((await S.saveQuote(ok, row)).id, QUOTE_ID);
    const dup = fakeDb({ tables: { fiat_onramp_quotes: () => ({ data: null, error: { code: '23505', message: 'duplicate' } }) } });
    await assert.rejects(S.saveQuote(dup, row), (e) => e instanceof S.StoreError && e.reason === 'duplicate_quote');
  });

  it('turns limit, fee and method rows into exact values', async () => {
    const db = fakeDb({
      tables: {
        fiat_transaction_limits: () => ({ data: [{ scope: 'country', country: 'GB', account_id: null, period: 'per_order', fiat_currency: 'GBP', max_minor: '900719925474099300', enabled: true }], error: null }),
        fiat_fee_configs: () => ({ data: [{ provider: null, fiat_currency: 'GBP', min_minor: '0', max_minor: null, flizy_fee_bps: 0, flizy_fee_fixed_minor: '0', enabled: false }], error: null }),
        fiat_payment_methods: () => ({ data: [methodRow({ enabled: 'yes' })], error: null }),
      },
    });
    const [limit] = await S.loadLimits(db, 'GBP');
    assert.equal(limit.maxMinor, 900719925474099300n);
    const [tier] = await S.loadFeeTiers(db, 'GBP');
    assert.equal(tier.bps, 0);
    assert.equal(tier.enabled, false);
    const [method] = await S.loadMethods(db, 'transak', 'GB');
    assert.equal(method.enabled, false, 'only a real true enables a method');
  });

  it('refuses an oversized configuration and a failed read instead of guessing', async () => {
    const big = fakeDb({ tables: { fiat_transaction_limits: () => ({ data: Array(S.MAX_CONFIG_ROWS).fill({}), error: null }) } });
    await assert.rejects(S.loadLimits(big, 'GBP'), (e) => e.reason === 'too_many_rows');
    const broken = fakeDb({ tables: { fiat_payment_methods: () => ({ data: null, error: { message: 'down' } }) } });
    await assert.rejects(S.loadMethods(broken, 'transak', 'GB'), (e) => e.reason === 'db_error');
  });

  it('refuses a spend total that is not an exact whole number', async () => {
    const bad = fakeDb({ rpcs: { fiat_onramp_recent_spend: () => ({ data: [{ last_24h_minor: 2 ** 60, last_30d_minor: 0 }], error: null }) } });
    await assert.rejects(S.recentSpend(bad, ACCOUNT, 'GBP'), (e) => e.reason === 'db_error');
    const good = fakeDb({ rpcs: { fiat_onramp_recent_spend: () => ({ data: [{ last_24h_minor: 100, last_30d_minor: '250' }], error: null }) } });
    assert.deepEqual(await S.recentSpend(good, ACCOUNT, 'GBP'), { last24hMinor: 100n, last30dMinor: 250n });
  });

  it('creates an order once per key, and maps every database refusal', async () => {
    const first = fakeDb({ rpcs: { fiat_onramp_create_order: () => ({ data: [{ order_id: ORDER_ID, created: true, refusal: null }], error: null }) } });
    assert.deepEqual(await S.createOrder(first, ACCOUNT, QUOTE_ID, 'order-key-0001'), { kind: 'created', orderId: ORDER_ID });
    assert.deepEqual(first.calls[0].args, { p_account_id: ACCOUNT, p_quote_id: QUOTE_ID, p_idempotency_key: 'order-key-0001' });
    const again = fakeDb({ rpcs: { fiat_onramp_create_order: () => ({ data: [{ order_id: ORDER_ID, created: false, refusal: null }], error: null }) } });
    assert.deepEqual(await S.createOrder(again, ACCOUNT, QUOTE_ID, 'order-key-0001'), { kind: 'existing', orderId: ORDER_ID });
    for (const reason of S.CREATE_REFUSALS) {
      const db = fakeDb({ rpcs: { fiat_onramp_create_order: () => ({ data: [{ order_id: null, created: false, refusal: reason }], error: null }) } });
      assert.deepEqual(await S.createOrder(db, ACCOUNT, QUOTE_ID, 'order-key-0001'), { kind: 'refused', reason });
    }
    const odd = fakeDb({ rpcs: { fiat_onramp_create_order: () => ({ data: [{ order_id: null, created: false, refusal: 'something_new' }], error: null }) } });
    await assert.rejects(S.createOrder(odd, ACCOUNT, QUOTE_ID, 'order-key-0001'), (e) => e.reason === 'db_error');
  });

  it('every refusal the database can return is one the store knows', () => {
    const sql = read(MIGRATION);
    const fromSql = new Set([...sql.matchAll(/null::uuid, false, '([a-z_]+)'::text/g)].map((m) => m[1]));
    for (const p of ['per_order', 'rolling_24h', 'rolling_30d']) fromSql.add(`over_${p}_limit`);
    assert.deepEqual([...fromSql].sort(), [...S.CREATE_REFUSALS].sort());
  });

  it('moves an order only along the lifecycle, and reports a lost race as false', async () => {
    const db = fakeDb({ rpcs: { fiat_onramp_move_order: () => ({ data: true, error: null }) } });
    assert.equal(await S.moveOrder(db, ORDER_ID, 'created', 'quoted', 'system'), true);
    assert.deepEqual(db.calls[0].args, { p_order_id: ORDER_ID, p_from: 'created', p_to: 'quoted', p_actor: 'system', p_detail: {} });
    const lost = fakeDb({ rpcs: { fiat_onramp_move_order: () => ({ data: false, error: null }) } });
    assert.equal(await S.moveOrder(lost, ORDER_ID, 'created', 'quoted', 'system'), false);
    const never = fakeDb();
    await assert.rejects(S.moveOrder(never, ORDER_ID, 'payment_authorised', 'available', 'provider'), (e) => e.reason === 'move_not_allowed');
    await assert.rejects(S.moveOrder(never, ORDER_ID, 'refunded', 'available', 'admin'), (e) => e.reason === 'move_not_allowed');
    assert.equal(never.calls.length, 0, 'a forbidden move never reaches the database');
  });
});

describe('the funding backend', () => {
  it('does nothing at all with the module off', async () => {
    const db = readyDb();
    await assert.rejects(V.priceQuote(db, off(), ACCOUNT, providerQuote(), NOW), (e) => e.reason === 'module_off');
    await assert.rejects(V.placeOrder(db, off(), { accountId: ACCOUNT, quoteId: QUOTE_ID, idempotencyKey: 'order-key-0001' }), (e) => e.reason === 'module_off');
    assert.equal(db.calls.length, 0);
  });

  it('prices a quote with the Flizy fee at 0 and stores every line', async () => {
    let inserted;
    const db = readyDb({ tables: { fiat_onramp_quotes: (call) => { inserted = call.ops.find((o) => o[0] === 'insert')[1]; return { data: storedQuote(), error: null }; } } });
    await V.priceQuote(db, on(), ACCOUNT, providerQuote(), NOW);
    assert.equal(inserted.flizy_fee_minor, '0');
    assert.equal(inserted.total_minor, '5000');
    assert.equal(inserted.crypto_amount_base, '12345678901234567');
    assert.equal(inserted.account_id, ACCOUNT);
  });

  it('places a good order through the database function', async () => {
    const db = readyDb();
    const out = await V.placeOrder(db, on(), { accountId: ACCOUNT, quoteId: QUOTE_ID, idempotencyKey: 'order-key-0001' });
    assert.deepEqual(out, { kind: 'created', orderId: ORDER_ID });
    const create = db.calls.find((c) => c.rpc === 'fiat_onramp_create_order');
    assert.ok(create);
    assert.equal(db.calls.some((c) => c.table === 'fiat_onramp_orders'), false, 'orders are only written by the database function');
  });

  it('refuses before the database is asked: bad ids, an unoffered route, over a limit, no wallet', async () => {
    const cases = [
      [{ quoteId: 'not-a-uuid' }, {}, ['quote_not_found']],
      [{ idempotencyKey: 'short' }, {}, ['bad_idempotency_key']],
      [{}, { tables: { fiat_onramp_quotes: () => ({ data: null, error: null }) } }, ['quote_not_found']],
      [{}, { tables: { fiat_payment_methods: () => ({ data: [], error: null }) } }, ['not_offered']],
      [{}, { tables: { accounts: () => ({ data: { agent_wallet_address: null }, error: null }) } }, ['no_wallet']],
      [{}, { tables: { fiat_transaction_limits: () => ({ data: [{ scope: 'country', country: 'GB', account_id: null, period: 'rolling_24h', fiat_currency: 'GBP', max_minor: '6000', enabled: true }], error: null }) }, rpcs: { fiat_onramp_recent_spend: () => ({ data: [{ last_24h_minor: 2000, last_30d_minor: 2000 }], error: null }) } }, ['over_rolling_24h_limit']],
      [{}, { tables: { fiat_onramp_quotes: () => ({ data: storedQuote({ country: 'NG', fiat_currency: 'NGN' }), error: null }) } }, ['served_by_other_route']],
      [{}, { tables: { fiat_onramp_quotes: () => ({ data: storedQuote({ network: 'base' }), error: null }) } }, ['network_not_delivered']],
    ];
    for (const [input, over, reasons] of cases) {
      const db = readyDb(over);
      const out = await V.placeOrder(db, on(), { accountId: ACCOUNT, quoteId: QUOTE_ID, idempotencyKey: 'order-key-0001', ...input });
      assert.deepEqual(out, { kind: 'refused', reasons }, JSON.stringify(reasons));
      assert.equal(db.calls.some((c) => c.rpc === 'fiat_onramp_create_order'), false, `${reasons} never reaches create`);
    }
  });

  it("passes the database's own refusal through, as the limit that counts", async () => {
    const db = readyDb({ rpcs: { fiat_onramp_create_order: () => ({ data: [{ order_id: null, created: false, refusal: 'over_rolling_30d_limit' }], error: null }) } });
    const out = await V.placeOrder(db, on(), { accountId: ACCOUNT, quoteId: QUOTE_ID, idempotencyKey: 'order-key-0001' });
    assert.deepEqual(out, { kind: 'refused', reasons: ['over_rolling_30d_limit'] });
  });

  it('refuses a malformed account id outright', async () => {
    await assert.rejects(V.placeOrder(readyDb(), on(), { accountId: 'x', quoteId: QUOTE_ID, idempotencyKey: 'order-key-0001' }), (e) => e.reason === 'bad_account');
  });
});

describe('the order-functions migration', () => {
  const sql = read(MIGRATION);

  it('decides each account one request at a time, and writes order and history together', () => {
    const create = /create or replace function public\.fiat_onramp_create_order[\s\S]*?\n\$\$;/.exec(sql)[0];
    const lock = create.indexOf('pg_advisory_xact_lock');
    assert.ok(lock > 0);
    for (const later of ['idempotency_key = p_idempotency_key', 'fiat_onramp_recent_spend(', 'insert into public.fiat_onramp_orders']) {
      assert.ok(create.indexOf(later) > lock, `${later} is after the lock`);
    }
    assert.match(create, /insert into public\.fiat_order_events[\s\S]*'created', 'system'/);
    assert.match(create, /destination_address[\s\S]*wallet/, 'the destination is the account wallet, read in the function');
    const move = /create or replace function public\.fiat_onramp_move_order[\s\S]*?\n\$\$;/.exec(sql)[0];
    assert.match(move, /where id = p_order_id and state = p_from/);
    assert.match(move, /insert into public\.fiat_order_events/);
  });

  it('counts every order but failed, cancelled and expired toward the limits, and allows one order per quote', () => {
    assert.match(sql, /o\.state not in \('failed', 'cancelled', 'expired'\)/);
    assert.match(sql, /create unique index if not exists fiat_onramp_orders_quote_once_idx\n\s+on public\.fiat_onramp_orders \(quote_id\) where quote_id is not null;/);
    assert.match(sql, /interval '30 seconds'/, 'the same staleness margin as the site');
  });

  it('is executable by the service role only, and checks that itself', () => {
    const fns = [...sql.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((m) => m[1]);
    assert.deepEqual(fns, ['fiat_onramp_recent_spend', 'fiat_onramp_create_order', 'fiat_onramp_move_order']);
    for (const f of fns) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated;`), f);
      assert.match(sql, new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to service_role;`), f);
    }
    assert.equal((sql.match(/set search_path = ''/g) || []).length, 3);
    assert.match(sql, /has_function_privilege\('anon', fn, 'execute'\)/);
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    assert.doesNotMatch(sql, /[^\x00-\x7F]/, 'plain ASCII');
  });
});

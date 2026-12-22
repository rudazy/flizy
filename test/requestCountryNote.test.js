/**
 * A request to a local phone number keeps its asset and its note.
 *
 * "request 50 tusd from 07080437343 for lunch" first asks which country the
 * number is in. The answer used to rebuild the request from the amount alone,
 * so it arrived as an ETH request with no reason. The question now carries the
 * asset and the note, as send's already did, and the payer's notice says what
 * the request is for.
 *
 * Run: node --test test/requestCountryNote.test.js
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');
const { VECTOR_SECRET } = require('./helpers/derivationVector');

process.env.WALLET_DERIVATION_SECRET = VECTOR_SECRET;

let fake = createFakeSupabase();
let fromImpl = (table) => fake.client.from(table);
mockSupabaseModule({ from: (table) => fromImpl(table) });

const runtimePath = require.resolve('../lib/runtime');
require.cache[runtimePath] = {
  id: runtimePath,
  filename: runtimePath,
  loaded: true,
  exports: {
    chain: { id: 'giwa_sepolia', name: 'GIWA Sepolia', chainId: 91342, nativeSymbol: 'ETH', rpcUrl: 'http://localhost:0' },
    supabase: { from: (t) => fake.client.from(t), rpc: (n, a) => fake.client.rpc(n, a) },
    provider: {},
    opsWallet: { address: '0x3333333333333333333333333333333333333333' },
    escrowWallet: { address: '0x4444444444444444444444444444444444444444' },
    txUrl: (h) => h,
    addressUrl: (a) => a,
    getOpsBalanceEth: async () => '1.0',
  },
};

const router = require('../lib/router');

const ORG = 'acc-org';
const ORG_WA = '2348012345678';
const PAYER_E164 = '2347080437343';

const acct = (id, u, a) => ({
  id, username: u, email: `${u}@e.com`, display_name: u, balance_eth: 0,
  is_admin: false, email_verified: true, agent_wallet_address: a,
});

async function org(text) {
  const sent = [];
  await router.handle(
    {
      channel: 'whatsapp', externalId: ORG_WA, key: `whatsapp:${ORG_WA}`, raw: {},
      reply: async (t) => sent.push(t),
      resolveVerifiedPhone: async () => null,
      requestPhone: async () => {},
    },
    text
  );
  return sent.join('\n');
}

const rows = () => fake.db.tables.payment_requests || [];
const outbox = () => (fake.db.tables.notifications || []).map((n) => String(n.body || ''));

beforeEach(() => {
  fromImpl = (table) => fake.client.from(table);
  fake = createFakeSupabase({
    accounts: [
      acct(ORG, 'whuffi', '0x1111111111111111111111111111111111111111'),
      acct('acc-a', 'ludarep', '0x2222222222222222222222222222222222222222'),
    ],
    channel_identities: [
      { id: 'i1', account_id: ORG, channel: 'whatsapp', external_id: ORG_WA, phone_e164: ORG_WA },
      { id: 'i2', account_id: 'acc-a', channel: 'whatsapp', external_id: PAYER_E164, phone_e164: PAYER_E164 },
    ],
    payment_requests: [], notifications: [], pots: [], transfers: [], pay_codes: [],
    link_codes: [], users: [], sessions: [], trusted_addresses: [], account_emails: [],
  });
});

describe('a request to a local number, through the country question', () => {
  it('keeps the asset and the note, and the payer reads what it is for', async () => {
    const asked = await org('request 50 tusd from 07080437343 for lunch');
    assert.equal(rows().length, 0, 'nothing is created before the country is known');
    assert.ok(asked.length > 0, 'the country question was asked');

    await org('Nigeria');
    assert.equal(rows().length, 1, 'the answer creates the request');
    const [row] = rows();
    assert.equal(row.asset, 'TUSD');
    assert.equal(row.note, 'lunch');
    assert.ok(outbox().some((b) => /requested 50 tUSD from you on Flizy\./.test(b) && /For: lunch/.test(b)), 'the payer is told what it is for');
  });

  it('a request with no note still works the same way', async () => {
    await org('request 0.01 from 07080437343');
    await org('Nigeria');
    assert.equal(rows().length, 1);
    assert.equal(rows()[0].asset, 'ETH');
    assert.equal(rows()[0].note ?? null, null);
  });
});

describe('the note is easy to find', () => {
  it('help, the command menu and the examples all show "for"', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'router.js'), 'utf8');
    assert.match(src, /request 0\.01 from \+234 708 043 7343 for lunch'\)\}   ask someone for money, and say what for/);
    const menu = router.commandMenu().find((m) => m.command === 'request');
    assert.match(menu.description, /for <reason>/);
    assert.ok(menu.description.length <= 100, 'fits a Discord slash command description');
  });
});

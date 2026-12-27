/**
 * A number written with its country code keeps that country.
 *
 * "send 0.01 ETH to +84942521686" from an account whose saved country is
 * Nigeria answered "Added +234 from your saved country code. Nigeria". The
 * parser read +84942521686 as international and handed on the digits alone;
 * the send path read those digits again, saw no plus, took 84942521686 for a
 * local number and prefixed the saved +234. A request from the same number
 * asked which country instead. The parser now keeps the plus.
 *
 * What is pinned: the parsed target of a send and of a request, read again,
 * is the Vietnamese number; a send to +84 never adds +234 or names Nigeria; a
 * request from +84 is created at once for the payer on that number, with no
 * country question; a number typed without a plus still takes the saved
 * country, as it always has.
 *
 * Run: node --test test/phoneCountryKept.test.js
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');
const { VECTOR_SECRET } = require('./helpers/derivationVector');

process.env.WALLET_DERIVATION_SECRET = VECTOR_SECRET;

let fake = createFakeSupabase();
mockSupabaseModule({ from: (table) => fake.client.from(table) });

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
const { parseSendCommand, parseRequestCommand } = require('../lib/commands/parse');
const { interpretPhoneInput } = require('../lib/phone');

const SENDER = 'acc-ng';
const SENDER_WA = '2348012345678';
const VN = '84942521686';

const account = (id, username, wallet, extra = {}) => ({
  id,
  username,
  email: `${username}@e.com`,
  display_name: username,
  balance_eth: 0,
  is_admin: false,
  email_verified: true,
  agent_wallet_address: wallet,
  ...extra,
});

async function say(text) {
  const sent = [];
  await router.handle(
    {
      channel: 'whatsapp',
      externalId: SENDER_WA,
      key: `whatsapp:${SENDER_WA}`,
      raw: {},
      reply: async (t) => sent.push(t),
      resolveVerifiedPhone: async () => null,
      requestPhone: async () => {},
    },
    text
  );
  return sent.join('\n');
}

const requests = () => fake.db.tables.payment_requests || [];

beforeEach(() => {
  fake = createFakeSupabase({
    accounts: [
      // Saved country Nigeria: the setting that turned +84 into +234.
      account(SENDER, 'ngsender', '0x1111111111111111111111111111111111111111', { default_calling_code: '234', default_country_iso: 'NG' }),
      account('acc-vn', 'vnpayer', '0x2222222222222222222222222222222222222222'),
    ],
    channel_identities: [
      { id: 'i1', account_id: SENDER, channel: 'whatsapp', external_id: SENDER_WA, phone_e164: SENDER_WA },
      { id: 'i2', account_id: 'acc-vn', channel: 'whatsapp', external_id: VN, phone_e164: VN },
    ],
    payment_requests: [], notifications: [], pots: [], transfers: [], pay_codes: [],
    link_codes: [], users: [], sessions: [], trusted_addresses: [], account_emails: [], claims: [],
  });
});

describe('the parser keeps the country of a number written with it', () => {
  it('a send to +84, read again, is the Vietnamese number', () => {
    for (const text of ['send 0.01 ETH to +84942521686', 'send 0.01 ETH to +84 942 521 686', 'send 0.01 to +84-942-521-686']) {
      const parsed = parseSendCommand(text);
      assert.equal(parsed.isPhone, true, text);
      assert.deepEqual(interpretPhoneInput(parsed.toRaw), { status: 'e164', e164: VN }, text);
    }
  });

  it('a request from +84, read again, is the Vietnamese number', () => {
    const parsed = parseRequestCommand('request 5 tusd from +84942521686');
    assert.deepEqual(interpretPhoneInput(parsed.fromRaw), { status: 'e164', e164: VN });
  });

  it('a local number still asks for a country, and keeps what was typed', () => {
    const parsed = parseSendCommand('send 0.01 ETH to 07080437343');
    assert.equal(parsed.toRaw, '07080437343');
    assert.equal(parsed.phoneNeedsCountry, true);
  });
});

describe('in chat, with Nigeria saved', () => {
  it('a send to +84 never adds +234 or names Nigeria', async () => {
    for (const text of ['send 0.01 ETH to +84942521686', 'send 0.01 ETH to +84 942 521 686']) {
      const out = await say(text);
      assert.doesNotMatch(out, /Added \+234|from your saved country code/, text);
      assert.doesNotMatch(out, /Nigeria/, text);
    }
  });

  it('a request from +84 is created at once, for the payer on that number', async () => {
    const out = await say('request 5 tusd from +84942521686 for lunch');
    assert.doesNotMatch(out, /which country|Nigeria|Added \+234/i);
    assert.equal(requests().length, 1, 'created without a country question');
    assert.equal(requests()[0].asset, 'TUSD');
    assert.equal(requests()[0].note, 'lunch');
  });

  it('a number typed without a plus still takes the saved country, and says so', async () => {
    const out = await say('send 0.01 ETH to 84942521686');
    assert.match(out, /Added \+234 from your saved country code\./);
  });
});

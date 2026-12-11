/**
 * Discord server networks (lib/discordServerNetworks.js, the gate in
 * lib/router.js, /networks in lib/discord/bot.js).
 *
 * Pinned: no setting means every network; a stored network no longer in the
 * registry is ignored, and if none is left everything that moves money is
 * refused rather than allowed; what an admin may type; the setting is cached
 * and a change is seen at once; a database failure is never read as "every
 * network". The router refuses everything but help, start, link, unlink,
 * lock, unlock and me in a server that does not allow its network, and
 * leaves DMs alone. /networks is for Manage Server only, checked on every
 * use, guild installs only, and shows or sets the setting.
 *
 * Run: node --test test/discordServerNetworks.test.js
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');

let fake = createFakeSupabase();
mockSupabaseModule({
  from: (table) => fake.client.from(table),
  rpc: (name, args) => fake.client.rpc(name, args),
});

const runtimePath = require.resolve('../lib/runtime');
require.cache[runtimePath] = {
  id: runtimePath,
  filename: runtimePath,
  loaded: true,
  exports: {
    chain: { id: 'giwa_sepolia', name: 'GIWA Sepolia', chainId: 91342, nativeSymbol: 'ETH', rpcUrl: 'http://localhost:0' },
    supabase: { from: (table) => fake.client.from(table), rpc: (name, args) => fake.client.rpc(name, args) },
    provider: { getCode: async () => '0x', getBalance: async () => 0n },
    opsWallet: { address: '0x3333333333333333333333333333333333333333' },
    escrowWallet: { address: '0x4444444444444444444444444444444444444444' },
    txUrl: (h) => `https://explorer.test/tx/${h}`,
    addressUrl: (a) => `https://explorer.test/address/${a}`,
    getOpsBalanceEth: async () => '1.0',
  },
};

const SN = require('../lib/discordServerNetworks');
const router = require('../lib/router');
const { DiscordBot } = require('../lib/discord/bot');
const { networksCommand, slashCommands } = require('../lib/discord/commands');

const GUILD = '998877665544332211';
const ADMIN = '123456789012345678';
const quiet = { info() {}, warn() {}, error() {} };
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

beforeEach(() => {
  fake = createFakeSupabase({ discord_server_networks: [] });
  SN.clearCache();
});

describe('a server\'s setting', () => {
  it('none means every network; unknown networks are dropped, and none left means none', () => {
    assert.equal(SN.effectiveChains(null), null);
    assert.equal(SN.effectiveChains([]), null);
    assert.deepEqual(SN.effectiveChains(['giwa_sepolia', 'giwa_sepolia']), ['giwa_sepolia']);
    assert.deepEqual(SN.effectiveChains(['gone_chain', 'giwa_sepolia']), ['giwa_sepolia']);
    assert.deepEqual(SN.effectiveChains(['gone_chain']), [], 'refuse rather than widen');
  });

  it('reads what an admin types: ids, chain numbers, names, or all', () => {
    assert.equal(SN.parseNetworks('all'), null);
    assert.equal(SN.parseNetworks(' ALL '), null);
    assert.deepEqual(SN.parseNetworks('giwa_sepolia'), ['giwa_sepolia']);
    assert.deepEqual(SN.parseNetworks('91342'), ['giwa_sepolia']);
    assert.deepEqual(SN.parseNetworks('GIWA Sepolia'), ['giwa_sepolia']);
    assert.deepEqual(SN.parseNetworks('giwa_sepolia, 91342'), ['giwa_sepolia']);
    assert.deepEqual(SN.parseNetworks('giwa_sepolia, base'), { unknown: ['base'] });
  });

  it('is stored, cached for a minute, and seen at once after a change', async () => {
    let t = 1_000_000;
    const now = () => t;
    assert.equal(await SN.allowedChainsFor(GUILD, { now }), null);
    await SN.setAllowedChains(GUILD, ['giwa_sepolia'], ADMIN, { now });
    assert.deepEqual(fake.db.tables.discord_server_networks.map((r) => [r.guild_id, r.chains, r.set_by]), [[GUILD, ['giwa_sepolia'], ADMIN]]);
    assert.deepEqual(await SN.allowedChainsFor(GUILD, { now }), ['giwa_sepolia'], 'the change clears the cache');
    // Written behind the cache's back: not seen until the minute is up.
    fake.db.tables.discord_server_networks[0].chains = ['gone_chain'];
    assert.deepEqual(await SN.allowedChainsFor(GUILD, { now }), ['giwa_sepolia']);
    t += SN.CACHE_MS;
    assert.deepEqual(await SN.allowedChainsFor(GUILD, { now }), []);
    await SN.setAllowedChains(GUILD, null, ADMIN, { now });
    assert.equal(fake.db.tables.discord_server_networks.length, 0, '"all" removes the row');
    assert.equal(await SN.allowedChainsFor(GUILD, { now }), null);
  });

  it('refuses a network not in the registry, and a malformed server id', async () => {
    await assert.rejects(SN.setAllowedChains(GUILD, ['base'], ADMIN), /unknown network/);
    await assert.rejects(SN.setAllowedChains('nope', ['giwa_sepolia'], ADMIN), /server id/);
    assert.equal(await SN.allowedChainsFor('nope'), null);
  });

  it('a database failure is an error, never "every network"', async () => {
    const broken = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'db down' } }) }) }) }) };
    await assert.rejects(SN.allowedChainsFor(GUILD, { client: broken }), /db down/);
  });
});

describe('the router in a server', () => {
  const ctx = (allowedChains, sent) => ({
    channel: 'discord',
    externalId: ADMIN,
    key: `discord:${ADMIN}`,
    raw: { guildId: GUILD },
    allowedChains,
    reply: async (text) => sent.push(text),
    resolveVerifiedPhone: async () => null,
    forgetMessage: async () => {},
  });

  it('refuses anything that could move money when the server does not allow this network', async () => {
    for (const text of ['balance', 'send 0.01 to ada', 'confirm', '123 456 789', 'swap 1 eth to flz']) {
      const sent = [];
      await router.handle(ctx(['other_chain'], sent), text);
      assert.equal(sent.length, 1, text);
      assert.match(sent[0], /^This server allows Flizy only on other_chain, not GIWA Sepolia, so money commands are off here\./, text);
      assert.match(sent[0], /\/networks/);
    }
  });

  it('says so plainly when the server\'s chosen networks are all gone', async () => {
    const sent = [];
    await router.handle(ctx([], sent), 'balance');
    assert.match(sent[0], /no longer supported, so money commands are off here/);
  });

  it('still answers help there, and lets a server that allows this network through', async () => {
    const help = [];
    await router.handle(ctx(['other_chain'], help), 'help');
    assert.ok(help.length > 0);
    assert.doesNotMatch(help.join('\n'), /money commands are off here/);
    const allowed = [];
    await router.handle(ctx(['giwa_sepolia'], allowed), 'balance');
    assert.doesNotMatch(allowed.join('\n'), /money commands are off here/);
    const anywhere = [];
    await router.handle(ctx(undefined, anywhere), 'balance');
    assert.doesNotMatch(anywhere.join('\n'), /money commands are off here/, 'a DM or a server that chose nothing');
  });

  it('keeps the commands that move no money open', () => {
    assert.deepEqual([...SN.NETWORK_FREE_VERBS].sort(), ['help', 'link', 'lock', 'me', 'start', 'unlink', 'unlock']);
  });
});

describe('/networks', () => {
  function interaction({ options = {}, manage = true, guildId = GUILD } = {}) {
    const calls = [];
    return {
      calls,
      user: { id: ADMIN, username: 'ada', bot: false },
      guildId,
      channelId: '112233445566778899',
      commandName: 'networks',
      memberPermissions: { has: (bit) => manage && bit === 32n },
      isChatInputCommand: () => true,
      options: { getString: (name) => (name in options ? options[name] : null) },
      deferReply: async (o) => calls.push(['deferReply', o]),
      editReply: async (o) => calls.push(['editReply', o.content]),
      followUp: async (o) => {
        calls.push(['followUp', o.content]);
        return { id: 'm1' };
      },
    };
  }
  const bot = (handle = async () => {}) =>
    new DiscordBot({ token: 't', router: { handle, commandMenu: () => [] }, log: quiet, refreshHandle: async () => {} });
  const said = (i) => i.calls.filter((c) => c[0] === 'editReply' || c[0] === 'followUp').map((c) => c[1]).join('\n');

  it('is for Manage Server, in servers, on guild installs only, and never a chat command name', () => {
    const c = networksCommand();
    assert.equal(c.default_member_permissions, '32');
    assert.deepEqual(c.contexts, [0]);
    assert.deepEqual(c.integration_types, [0]);
    assert.throws(() => slashCommands([{ command: 'networks', description: 'x' }]), /duplicate/);
  });

  it('checks the permission again, whatever Discord showed', async () => {
    const i = interaction({ options: { set: 'giwa_sepolia' }, manage: false });
    await bot().handleInteraction(i);
    assert.match(said(i), /Only members who can manage this server/);
    assert.equal(fake.db.tables.discord_server_networks.length, 0);
  });

  it('shows, sets and clears the setting, and names an unknown network', async () => {
    let i = interaction();
    await bot().handleInteraction(i);
    assert.match(said(i), /can use every network here/);

    i = interaction({ options: { set: 'giwa_sepolia' } });
    await bot().handleInteraction(i);
    assert.match(said(i), /can use only: GIWA Sepolia/);
    assert.deepEqual(fake.db.tables.discord_server_networks[0].chains, ['giwa_sepolia']);
    assert.equal(fake.db.tables.discord_server_networks[0].set_by, ADMIN);

    i = interaction({ options: { set: 'base' } });
    await bot().handleInteraction(i);
    assert.match(said(i), /Not a network Flizy supports: base/);
    assert.deepEqual(fake.db.tables.discord_server_networks[0].chains, ['giwa_sepolia'], 'unchanged');

    i = interaction({ options: { set: 'all' } });
    await bot().handleInteraction(i);
    assert.match(said(i), /every network in this server/);
    assert.equal(fake.db.tables.discord_server_networks.length, 0);
  });

  it('every other command carries the server\'s setting to the router, and stops when it cannot be read', async () => {
    const seen = [];
    const b = new DiscordBot({
      token: 't',
      router: { handle: async (ctx, text) => seen.push([ctx.allowedChains, text]), commandMenu: () => [] },
      log: quiet,
      refreshHandle: async () => {},
      serverNetworks: { allowedChainsFor: async () => ['giwa_sepolia'] },
    });
    const i = interaction();
    i.commandName = 'balance';
    await b.handleInteraction(i);
    assert.deepEqual(seen, [[['giwa_sepolia'], 'balance']]);

    const down = new DiscordBot({
      token: 't',
      router: { handle: async () => seen.push('ran'), commandMenu: () => [] },
      log: quiet,
      refreshHandle: async () => {},
      serverNetworks: { allowedChainsFor: async () => { throw new Error('db down'); } },
    });
    const j = interaction();
    j.commandName = 'balance';
    await down.handleInteraction(j);
    assert.equal(seen.length, 1, 'the router never ran');
    assert.match(said(j), /Could not read this server's Flizy settings, so nothing was done/);
  });
});

describe('the table', () => {
  it('is additive, service role only, and checks its values', () => {
    const sql = read('supabase/migrations/20261211120000_discord_server_networks.sql');
    assert.match(sql, /create table if not exists public\.discord_server_networks \(\s*guild_id text primary key,/);
    assert.match(sql, /check \(guild_id ~ '\^\[0-9\]\{17,20\}\$'\)/);
    assert.match(sql, /check \(cardinality\(chains\) between 1 and 25\)/);
    assert.match(sql, /alter table public\.discord_server_networks enable row level security;/);
    assert.match(sql, /revoke all on table public\.discord_server_networks from public, anon, authenticated;/);
    assert.doesNotMatch(sql, /\b(drop table|alter table [^;]* drop)\b/i);
  });
});

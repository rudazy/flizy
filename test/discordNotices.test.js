/**
 * Notices on Discord (D3): direct messages to people who use the Discord bot.
 *
 * Covers: a notice is a DM to that person, split at 2000 characters, pinging
 * nobody; an error Discord will always repeat (cannot message this user,
 * unknown user, not a user id) is marked permanent, anything else is not; on
 * ready, the Discord process registers its sender, drains Discord's outbox and
 * runs the approval watcher; a permanent failure is not queued and a queued one
 * fails at once, while a passing failure still retries; and a Discord identity
 * is messaged only once its owner has used the bot, on the bot side and on the
 * site, which keeps its own copy of the rule.
 *
 * Run: node --test test/discordNotices.test.js
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');

let fake = createFakeSupabase();
mockSupabaseModule({ from: (table) => fake.client.from(table) });

const notify = require('../lib/notify');
const { DiscordBot, PERMANENT_DM_CODES } = require('../lib/discord/bot');
const { NEEDS_BOT_USE } = require('../lib/channelKey');

const USER = '123456789012345678';
const ACCOUNT = 'acc-d';
const quiet = { info() {}, warn() {}, error() {} };

/** A stand-in for the discord.js client: users.fetch -> createDM -> send. */
function fakeClient({ failWith } = {}) {
  const sent = [];
  return {
    sent,
    users: {
      fetch: async (id) => {
        if (failWith) throw failWith;
        return { id, createDM: async () => ({ send: async (msg) => sent.push(msg) }) };
      },
    },
  };
}
const apiError = (code) => Object.assign(new Error(`Discord API error ${code}`), { code });
const botWith = (client, wiring) => new DiscordBot({ token: 't', router: { handle: async () => {}, commandMenu: () => [] }, client, log: quiet, wiring, refreshHandle: async () => {} });

describe('a notice to a Discord user', () => {
  it('is a direct message, split at 2000 characters, pinging nobody', async () => {
    const client = fakeClient();
    await botWith(client).sendToIdentity(USER, `${'a'.repeat(1500)}\n${'b'.repeat(1500)}`);
    assert.equal(client.sent.length, 2);
    assert.ok(client.sent.every((m) => m.content.length <= 2000));
    assert.ok(client.sent.every((m) => JSON.stringify(m.allowedMentions) === JSON.stringify({ parse: [] })));
  });

  it('marks what Discord will always refuse as permanent, and nothing else', async () => {
    for (const code of PERMANENT_DM_CODES) {
      await assert.rejects(botWith(fakeClient({ failWith: apiError(code) })).sendToIdentity(USER, 'hi'), (e) => e.permanent === true, String(code));
    }
    await assert.rejects(botWith(fakeClient({ failWith: apiError(500) })).sendToIdentity(USER, 'hi'), (e) => !e.permanent, 'a server error may pass');
    await assert.rejects(botWith(fakeClient()).sendToIdentity('not-an-id', 'hi'), (e) => e.permanent === true);
    assert.deepEqual([...PERMANENT_DM_CODES].sort(), [10013, 50007]);
  });
});

describe('when the Discord process is ready', () => {
  it('registers its sender, drains its outbox and watches its approvals', async () => {
    const calls = [];
    const client = fakeClient();
    client.application = { commands: { set: async (c) => calls.push(['commands', c.length]) } };
    client.user = { tag: 'Flizy#0001' };
    const bot = botWith(client, {
      registerChannelSender: (ch, fn) => calls.push(['sender', ch, fn]),
      startOutboxDrain: (ch, ms) => calls.push(['drain', ch, typeof ms]),
      startApprovalWatcher: () => calls.push(['watcher']),
    });
    await bot.onReady();
    // /flizy, the Discord-only extras, and /networks.
    assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['sender', 'discord'], ['drain', 'discord'], ['watcher'], ['commands', 1 + require('../lib/discord/commands').DISCORD_EXTRA_MENU.length + 1]]);
    await calls[0][2](USER, 'You received 5 tUSD.');
    assert.equal(client.sent[0].content, 'You received 5 tUSD.', 'the registered sender is the DM');
  });
});

describe('the outbox and permanent failures', () => {
  beforeEach(() => {
    fake = createFakeSupabase({ notifications: [] });
  });
  const rows = () => fake.db.tables.notifications;

  it('a direct send that fails for good is not queued; one that may pass is', async () => {
    notify.registerChannelSender('discord', async () => {
      throw Object.assign(new Error('Cannot send messages to this user'), { permanent: true });
    });
    assert.equal(await notify.deliver({ accountId: ACCOUNT, channel: 'discord', externalId: USER, body: 'hi' }), 'failed');
    assert.equal(rows().length, 0);

    notify.registerChannelSender('discord', async () => {
      throw new Error('gateway hiccup');
    });
    assert.equal(await notify.deliver({ accountId: ACCOUNT, channel: 'discord', externalId: USER, body: 'hi' }), 'queued');
    assert.equal(rows().length, 1);
  });

  it('a queued notice fails at once on a permanent error, and retries on any other', async () => {
    fake = createFakeSupabase({
      notifications: [
        { id: 'n1', channel: 'discord', external_id: USER, body: 'a', status: 'pending', attempts: 0, created_at: '2026-12-04T10:00:00Z' },
        { id: 'n2', channel: 'discord', external_id: '223456789012345678', body: 'b', status: 'pending', attempts: 0, created_at: '2026-12-04T10:01:00Z' },
      ],
    });
    notify.registerChannelSender('discord', async (id) => {
      if (id === USER) throw Object.assign(new Error('Cannot send messages to this user'), { permanent: true });
      throw new Error('gateway hiccup');
    });
    await notify.drainOutbox('discord');
    const byId = Object.fromEntries(rows().map((r) => [r.id, r]));
    assert.deepEqual([byId.n1.status, byId.n1.attempts], ['failed', 1]);
    assert.deepEqual([byId.n2.status, byId.n2.attempts], ['pending', 1]);
  });
});

describe('who is messaged on Discord', () => {
  function seed(withSession) {
    fake = createFakeSupabase({
      channel_identities: [
        { id: 'i1', account_id: ACCOUNT, channel: 'discord', external_id: USER, phone_e164: null },
        { id: 'i2', account_id: ACCOUNT, channel: 'telegram', external_id: '111', phone_e164: null },
      ],
      sessions: withSession ? [{ id: 's1', account_id: ACCOUNT, channel: 'discord', external_id: USER, is_locked: false }] : [],
      notifications: [],
    });
  }
  const queuedChannels = () => (fake.db.tables.notifications || []).map((r) => r.channel).sort();

  beforeEach(() => {
    // No sender in this process: every notice is queued for its channel's process.
    notify.registerChannelSender('discord', async () => {
      throw new Error('unused');
    });
  });

  it('nobody who only linked Discord on the site, to receive claims', async () => {
    seed(false);
    assert.equal(await notify.reachable(ACCOUNT, 'discord', USER), false);
    await notify.notifyAccount(ACCOUNT, 'a notice');
    assert.deepEqual(queuedChannels(), ['telegram']);
  });

  it('someone who has used the bot', async () => {
    seed(true);
    assert.equal(await notify.reachable(ACCOUNT, 'discord', USER), true);
    await notify.notifyAccount(ACCOUNT, 'a notice');
    assert.deepEqual(queuedChannels(), ['discord', 'telegram']);
  });

  it('applies only to Discord; WhatsApp and Telegram are reachable as before', async () => {
    seed(false);
    assert.deepEqual([...NEEDS_BOT_USE], ['discord']);
    assert.equal(await notify.reachable(ACCOUNT, 'telegram', '111'), true);
  });

  it('the site keeps the same rule in its own copy', () => {
    const web = fs.readFileSync(path.join(__dirname, '..', 'web', 'lib', 'notifyChannels.ts'), 'utf8');
    assert.match(web, /const NEEDS_BOT_USE = new Set\(\['discord'\]\);/);
    assert.match(web, /if \(NEEDS_BOT_USE\.has\(String\(row\.channel\)\)\) \{[\s\S]{0,400}\.from\('sessions'\)[\s\S]{0,300}if \(sessionErr \|\| !session \|\| !session\.length\) continue;/);
  });
});

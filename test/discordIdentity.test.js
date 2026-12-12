/**
 * Discord as a chat channel (D2): the engine names it, renders its commands,
 * knows it has buttons and slash commands, keeps its handle fresh, names its
 * chat on an approval page, refuses a second Discord with its own words, and
 * can store a Discord approval once both migrations have run.
 *
 * Covers: commands render as /cmd; buttons, slash-command answers and the
 * channel's name; the help text for Discord; the quick buy amounts as buttons;
 * the approval page's chat label; the second-Discord refusal; the display
 * handle refresh (Discord names only, Telegram unchanged); and the two
 * migrations, which widen chat_approvals without ever removing a rule the
 * running bots check for.
 *
 * Run: node --test test/discordIdentity.test.js
 */

const { describe, it, before, beforeEach } = require('node:test');
// Made-up settings for lib/config.js: the root .env is not read under test.
require('./helpers/testEnv');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase, mockSupabaseModule } = require('./helpers/fakeSupabase');

// The identity module reads the database through lib/supabase: route it to a
// fake before anything loads it.
let fake = createFakeSupabase({ channel_identities: [] });
mockSupabaseModule({ from: (t) => fake.client.from(t) });

const { renderCommand, renderCommands } = require('../lib/commands/render');
const chat = require('../lib/commands/chat');
const { chatLabelFor } = require('../lib/chatApprovals');
const { REBIND_POLICY, BindError, bindChannelIdentity } = require('../lib/channelBind');
const identity = require('../lib/identity');
const buyAmounts = require('../lib/buyAmounts');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DISCORD = { channel: 'discord', externalId: '123456789012345678', key: 'discord:123456789012345678', displayHandle: 'ada' };
const TELEGRAM = { channel: 'telegram', externalId: '100200300', key: 'telegram:100200300' };
const WHATSAPP = { channel: 'whatsapp', externalId: '2348012345678', key: '2348012345678' };

describe('how Discord types and sees commands', () => {
  it('renders commands with a slash, like Telegram', () => {
    assert.equal(renderCommand('unlock', 'discord'), '/unlock');
    assert.equal(renderCommands('Send {{cmd:help}} or {{cmd:send 1 to ada}}', 'discord'), 'Send /help or /send 1 to ada');
    assert.equal(renderCommand('unlock', 'whatsapp'), 'flizy unlock');
  });

  it('has buttons and slash commands, and is called Discord', () => {
    assert.deepEqual([chat.isDiscord(DISCORD), chat.hasButtons(DISCORD), chat.usesSlashCommands(DISCORD), chat.channelName(DISCORD)], [true, true, true, 'Discord']);
    assert.deepEqual([chat.hasButtons(TELEGRAM), chat.usesSlashCommands(TELEGRAM), chat.channelName(TELEGRAM)], [true, true, 'Telegram']);
    assert.deepEqual([chat.hasButtons(WHATSAPP), chat.usesSlashCommands(WHATSAPP), chat.channelName(WHATSAPP)], [false, false, 'WhatsApp']);
  });

  it('the help text says to use slash commands, and that replies are private', () => {
    const { helpText } = require('../lib/router');
    const text = helpText(DISCORD);
    assert.match(text, /Use the slash commands, or \/flizy with any command\. Only you see the replies\./);
    assert.doesNotMatch(text, /Start each command with: flizy/);
    assert.match(helpText(TELEGRAM), /Type a command with \/ or the same words\./);
  });

  it('the router answers unknown commands, and puts approval links on a button, where the channel has them', () => {
    const src = read('lib/router.js');
    // Three: the two unknown-command replies, and a bare PIN-length number that is not taken for a PIN.
    assert.equal((src.match(/if \(usesSlashCommands\(ctx\)\) \{\n\s+await reply\(ctx, `(Not a Flizy command|Unknown command)/g) || []).length, 3);
    assert.match(src, /function approvalButtons\(ctx, url\) \{\n\s+return hasButtons\(ctx\) \?/);
    assert.equal((src.match(/withButtons: hasButtons\(ctx\),/g) || []).length, 2, 'both quick-buy prompts');
  });

  it('quick buy amounts come as buttons where the channel has them', () => {
    const args = { symbol: 'FLZ', address: '0x' + '11'.repeat(20), amounts: ['0.01', '0.05'] };
    assert.ok(buyAmounts.buyPrompt({ ...args, withButtons: true }).buttons.length > 0);
    assert.equal(buyAmounts.buyPrompt({ ...args, withButtons: false }).buttons, undefined);
  });
});

describe('a Discord chat on the approval page', () => {
  it('is named by its username, else the last four digits of its id', () => {
    assert.equal(chatLabelFor(DISCORD), 'Discord @ada');
    assert.equal(chatLabelFor({ ...DISCORD, displayHandle: 'a.b_c9' }), 'Discord @a.b_c9');
    assert.equal(chatLabelFor({ ...DISCORD, displayHandle: null }), 'Discord ending 5678');
    assert.equal(chatLabelFor({ ...DISCORD, displayHandle: '<@everyone>' }), 'Discord @everyone', 'markup is stripped');
  });
});

describe('a second Discord on the same account', () => {
  beforeEach(() => {
    fake = createFakeSupabase({
      accounts: [{ id: 'acc-a', display_name: 'A' }],
      channel_identities: [],
      identity_events: [],
      identity_bind_attempts: [],
    });
  });

  const bind = (externalId, displayHandle) =>
    bindChannelIdentity(fake.client, { accountId: 'acc-a', channel: 'discord', externalId, displayHandle, rebindPolicy: REBIND_POLICY.MOVE });

  it('is refused, naming the Discord account already linked', async () => {
    await bind('111111111111111111', 'ada');
    await assert.rejects(() => bind('222222222222222222', 'bob'), (err) => err instanceof BindError && err.message === 'First disconnect the Discord account @ada');
  });

  it('without a usable name, says Discord', async () => {
    await bind('111111111111111111', null);
    await assert.rejects(() => bind('222222222222222222', 'bob'), (err) => err instanceof BindError && err.message === 'First disconnect your Discord.');
  });
});

describe('the display handle refresh', () => {
  before(() => {
    fake = createFakeSupabase({
      channel_identities: [
        { id: 'i-d', channel: 'discord', external_id: '123456789012345678', display_handle: 'old_name' },
        { id: 'i-t', channel: 'telegram', external_id: '100200300', display_handle: 'tg_old' },
      ],
    });
  });
  const handleOf = (id) => fake.db.tables.channel_identities.find((r) => r.id === id).display_handle;

  it('updates a linked Discord identity with a valid Discord name', async () => {
    await identity.refreshDiscordDisplayHandle('123456789012345678', '@new.name');
    assert.equal(handleOf('i-d'), 'new.name');
  });

  it('ignores a name Discord would not issue, and an identity that does not exist', async () => {
    for (const bad of ['a', 'has space', 'x'.repeat(33), 'semi;colon']) {
      await identity.refreshDiscordDisplayHandle('123456789012345678', bad);
      assert.equal(handleOf('i-d'), 'new.name', bad);
    }
    await identity.refreshDiscordDisplayHandle('999999999999999999', 'ghost');
    assert.equal(fake.db.tables.channel_identities.length, 2, 'never creates an identity');
  });

  it('Telegram keeps taking the name as the Bot API reports it, unchanged', async () => {
    // The original accepted any non-empty name; a stricter pattern here would
    // be a Telegram behaviour change hiding inside a refactor.
    for (const name of ['Ab', 'name.with-dots', 'x'.repeat(40)]) {
      await identity.refreshTelegramDisplayHandle('100200300', name);
      assert.equal(handleOf('i-t'), name, name);
    }
  });
});

describe('the approval migrations: expand, deploy, contract', () => {
  const expand = read('supabase/migrations/20261204120000_chat_approvals_discord_expand.sql');
  const contract = read('supabase/migrations/20261204130000_chat_approvals_discord_contract.sql');

  it('step 1 adds a rule that allows discord, and keeps the rule the running bots check for', () => {
    assert.match(expand, /add constraint chat_approvals_channel_check_v2\s+check \(channel in \('whatsapp', 'telegram', 'discord'\)\);/);
    assert.doesNotMatch(expand.replace(/^--.*$/gm, ''), /drop constraint if exists chat_approvals_channel_check;/);
  });

  it('step 2 refuses to run before step 1, then drops the old rule', () => {
    const body = contract.replace(/^--.*$/gm, '');
    assert.ok(body.indexOf("raise exception 'apply 20261204120000") < body.indexOf('drop constraint if exists chat_approvals_channel_check;'));
    assert.ok('20261204120000_chat_approvals_discord_expand.sql' < '20261204130000_chat_approvals_discord_contract.sql', 'runs in that order');
  });

  it('the code now checks for the new rule only', () => {
    for (const manifest of ['lib/generated/schemaManifest.json', 'web/lib/generated/schemaManifest.json']) {
      const text = read(manifest);
      assert.match(text, /"chat_approvals\.chat_approvals_channel_check_v2"/, manifest);
      assert.doesNotMatch(text, /"chat_approvals\.chat_approvals_channel_check"/, manifest);
    }
  });
});

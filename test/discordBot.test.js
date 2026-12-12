/**
 * The Discord client (lib/discord/bot.js, lib/discord/commands.js).
 *
 * Covers: the slash commands are the chat menu plus /flizy, installable to a
 * server and to a person, usable in servers and DMs; a command reaches the
 * router as the text a chat user would type; every reply is ephemeral, never
 * pings anyone, and nothing is ever posted to a channel; a command is
 * acknowledged before the router runs, answered when the router stays quiet or
 * fails, split at 2000 characters, and held to 5 follow-ups; buttons carry only
 * values on the shared allowlist, lose their buttons when pressed, and reach
 * the router as the same word; the ctx has no phone request; and the package,
 * entry point and service are wired as the other bots are.
 *
 * Run: node --test test/discordBot.test.js
 */

const { describe, it, beforeEach } = require('node:test');
// Made-up settings for lib/config.js: the root .env is not read under test.
require('./helpers/testEnv');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { slashCommands, commandText, FREE_TEXT_COMMAND } = require('../lib/discord/commands');
const { DiscordBot, splitMessage, toComponents, MAX_MESSAGE, MAX_FOLLOWUPS } = require('../lib/discord/bot');
const { isAllowedButtonValue } = require('../lib/chatButtons');
const { TelegramBot } = require('../lib/telegram/bot');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const EPHEMERAL = 64;
const quiet = { info() {}, warn() {}, error() {} };

/** A stand-in for a discord.js interaction that records every call. */
function fakeInteraction({ kind = 'command', commandName = 'balance', options = {}, customId = '', user = {} } = {}) {
  const calls = [];
  let nextId = 1;
  const interaction = {
    calls,
    user: { id: '123456789012345678', username: 'ada', bot: false, ...user },
    guildId: '998877665544332211',
    channelId: '112233445566778899',
    commandName,
    customId,
    isChatInputCommand: () => kind === 'command',
    isButton: () => kind === 'button',
    options: { getString: (name) => (name in options ? options[name] : null) },
    deferReply: async (o) => calls.push(['deferReply', o]),
    editReply: async (o) => calls.push(['editReply', o]),
    followUp: async (o) => {
      calls.push(['followUp', o]);
      return { id: `m${nextId++}` };
    },
    update: async (o) => calls.push(['update', o]),
    webhook: { editMessage: async (id, o) => calls.push(['webhook.editMessage', id, o]) },
    // Posting to the channel would show a reply to everyone: never allowed.
    channel: {
      send: async () => {
        throw new Error('posted to the channel');
      },
    },
  };
  return interaction;
}

function botWith(handle) {
  const seen = [];
  const router = {
    commandMenu: () => [{ command: 'balance', description: 'Wallet: what you can spend' }],
    handle: async (ctx, text) => {
      seen.push({ ctx, text });
      if (handle) await handle(ctx, text);
    },
  };
  const refreshed = [];
  const refreshHandle = async (id, name) => refreshed.push([id, name]);
  // A server that chose no networks (lib/discordServerNetworks.js): nothing read from a database.
  const serverNetworks = { allowedChainsFor: async () => null };
  return { bot: new DiscordBot({ token: 't', router, log: quiet, refreshHandle, serverNetworks }), seen, refreshed };
}

describe('the slash commands', () => {
  const menu = [
    { command: 'send', description: 'Payments: pay someone' },
    { command: 'balance', description: 'Wallet: what you can spend' },
  ];

  it('are the chat menu, each with a details option, plus /flizy for anything typed', () => {
    const cmds = slashCommands(menu);
    assert.deepEqual(cmds.map((c) => c.name), ['send', 'balance', FREE_TEXT_COMMAND]);
    // details is required where the bare command does nothing (send), optional where it runs alone (balance).
    assert.deepEqual(cmds[0].options.map((o) => [o.name, o.type, o.required]), [['details', 3, true]]);
    assert.deepEqual(cmds[1].options.map((o) => [o.name, o.type, o.required]), [['details', 3, false]]);
    assert.deepEqual(cmds[2].options.map((o) => [o.name, o.required]), [['command', true]]);
  });

  it('require details exactly where the router would not run the bare command', () => {
    const { isFlizyCommandBody } = require('../lib/commands/parse');
    const router = require('../lib/router');
    const cmds = slashCommands(router.commandMenu());
    for (const c of cmds.filter((x) => x.name !== FREE_TEXT_COMMAND)) {
      assert.equal(c.options[0].required, !isFlizyCommandBody(c.name), c.name);
    }
    const required = cmds.filter((c) => c.name !== FREE_TEXT_COMMAND && c.options[0].required).map((c) => c.name);
    assert.ok(required.includes('link'), '/link needs its code');
    assert.ok(required.includes('send'));
    assert.ok(!required.includes('help') && !required.includes('balance'));
  });

  it('install to a server and to a person, and work in servers, DMs with the bot and other DMs', () => {
    for (const c of slashCommands(menu)) {
      assert.deepEqual(c.integration_types, [0, 1], c.name);
      assert.deepEqual(c.contexts, [0, 1, 2], c.name);
      assert.equal(c.default_member_permissions, undefined, `${c.name} is for everyone`);
    }
  });

  it('refuse a name or description Discord would reject, and duplicates', () => {
    assert.throws(() => slashCommands([{ command: 'Send', description: 'x' }]), /not allowed/);
    assert.throws(() => slashCommands([{ command: 'send', description: '' }]), /1 to 100/);
    assert.throws(() => slashCommands([{ command: 'send', description: 'x'.repeat(101) }]), /1 to 100/);
    assert.throws(() => slashCommands([...menu, menu[0]]), /duplicate/);
    assert.throws(() => slashCommands([{ command: 'flizy', description: 'x' }]), /duplicate/);
  });

  it('the real chat menu fits every Discord rule', () => {
    const router = require('../lib/router');
    const cmds = slashCommands(router.commandMenu());
    assert.equal(cmds.length, router.commandMenu().length + 1);
  });

  it('Discord also lists /unlink, which Telegram types instead, and the bot publishes it', () => {
    const router = require('../lib/router');
    const { DISCORD_EXTRA_MENU } = require('../lib/discord/commands');
    assert.ok(!router.commandMenu().some((m) => m.command === 'unlink'), "Telegram's menu is unchanged");
    const cmds = slashCommands([...router.commandMenu(), ...DISCORD_EXTRA_MENU]);
    const unlink = cmds.find((c) => c.name === 'unlink');
    assert.ok(unlink, '/unlink is listed');
    assert.equal(unlink.options[0].required, false, 'bare /unlink runs');
    assert.equal(commandText('unlink', () => null), 'unlink');
    const bot = fs.readFileSync(path.join(__dirname, '..', 'lib', 'discord', 'bot.js'), 'utf8');
    assert.match(bot, /slashCommands([...this.router.commandMenu(), ...DISCORD_EXTRA_MENU])/);
  });

  it('reach the router as the text a chat user would type', () => {
    const opts = (o) => (name) => (name in o ? o[name] : null);
    assert.equal(commandText('send', opts({ details: '  10 tusd   to ada ' })), 'send 10 tusd to ada');
    assert.equal(commandText('balance', opts({})), 'balance');
    assert.equal(commandText('flizy', opts({ command: 'request 5 tusd from bob' })), 'request 5 tusd from bob');
    assert.equal(commandText('flizy', opts({})), '');
    assert.equal(commandText('../x', opts({ details: 'y' })), '');
  });

  it('take a whole pasted chat message in details as the same command', () => {
    const opts = (o) => (name) => (name in o ? o[name] : null);
    const { isFlizyCommandBody } = require('../lib/commands/parse');
    for (const pasted of ['flizy link AB12CD34EF', 'link AB12CD34EF', 'FLIZY LINK AB12CD34EF', 'AB12CD34EF']) {
      const text = commandText('link', opts({ details: pasted }));
      assert.equal(text.toLowerCase(), 'link ab12cd34ef', pasted);
      assert.ok(isFlizyCommandBody(text), `the router runs it: ${pasted}`);
    }
    assert.equal(commandText('send', opts({ details: 'flizy send 10 tusd to ada' })), 'send 10 tusd to ada');
    // Only a whole repeated word goes: a details text that merely starts with the name stays.
    assert.equal(commandText('send', opts({ details: 'sender' })), 'send sender');
    assert.equal(commandText('link', opts({ details: 'linkXYZ' })), 'link linkXYZ');
  });
});

describe('a command', () => {
  let interaction;
  beforeEach(() => {
    interaction = fakeInteraction({ commandName: 'send', options: { details: '10 tusd to ada' } });
  });

  it('is acknowledged as ephemeral before the router runs, then answered in that reply', async () => {
    const { bot, seen } = botWith(async (ctx) => {
      assert.deepEqual(interaction.calls[0], ['deferReply', { flags: EPHEMERAL }], 'deferred first');
      await ctx.reply('Sent.');
    });
    await bot.handleInteraction(interaction);
    assert.equal(seen[0].text, 'send 10 tusd to ada');
    assert.deepEqual(interaction.calls[1], ['editReply', { content: 'Sent.', components: [], allowedMentions: { parse: [] } }]);
  });

  it('sends every later reply as an ephemeral follow-up that pings nobody', async () => {
    const { bot } = botWith(async (ctx) => {
      await ctx.reply('one');
      await ctx.reply('two', { buttons: [[{ label: 'Confirm', value: 'confirm' }]] });
    });
    await bot.handleInteraction(interaction);
    const follow = interaction.calls.filter((c) => c[0] === 'followUp');
    assert.equal(follow.length, 1);
    assert.equal(follow[0][1].flags, EPHEMERAL);
    assert.deepEqual(follow[0][1].allowedMentions, { parse: [] });
    assert.equal(follow[0][1].components[0].components[0].custom_id, 'confirm');
  });

  it('is answered even when the router stays quiet, or fails', async () => {
    await botWith().bot.handleInteraction(interaction);
    assert.match(interaction.calls.at(-1)[1].content, /Not a Flizy command/);

    const failing = fakeInteraction({ commandName: 'balance' });
    await botWith(async () => {
      throw new Error('db down');
    }).bot.handleInteraction(failing);
    assert.match(failing.calls.at(-1)[1].content, /nothing was done/);
    assert.doesNotMatch(failing.calls.at(-1)[1].content, /db down/, 'no internal detail');
  });

  it('splits a long reply at 2000 characters, buttons on the last part', async () => {
    const long = `${'a'.repeat(1500)}\n${'b'.repeat(1500)}`;
    const { bot } = botWith(async (ctx) => ctx.reply(long, { buttons: [[{ label: 'Cancel', value: 'cancel' }]] }));
    await bot.handleInteraction(interaction);
    const sent = interaction.calls.filter((c) => c[0] === 'editReply' || c[0] === 'followUp');
    assert.equal(sent.length, 2);
    assert.ok(sent.every((c) => c[1].content.length <= MAX_MESSAGE));
    assert.deepEqual(sent[0][1].components, []);
    assert.equal(sent[1][1].components[0].components[0].custom_id, 'cancel');
  });

  it('never sends more than 5 follow-ups: the rest folds into the last message', async () => {
    const { bot } = botWith(async (ctx) => {
      for (let i = 0; i < 8; i += 1) await ctx.reply(`line ${i}`);
    });
    await bot.handleInteraction(interaction);
    assert.equal(interaction.calls.filter((c) => c[0] === 'followUp').length, MAX_FOLLOWUPS);
    const folds = interaction.calls.filter((c) => c[0] === 'webhook.editMessage');
    assert.equal(folds.length, 2);
    assert.equal(folds.at(-1)[1], 'm5', 'edits the last follow-up');
    assert.match(folds.at(-1)[2].content, /line 5\n\nline 6\n\nline 7$/);
  });

  it('from another bot is ignored', async () => {
    const fromBot = fakeInteraction({ user: { bot: true } });
    const { bot, seen } = botWith();
    await bot.handleInteraction(fromBot);
    assert.equal(seen.length, 0);
    assert.equal(fromBot.calls.length, 0);
  });

  it('gives the router a Discord ctx with no phone request', async () => {
    const { bot, seen } = botWith(async (ctx) => ctx.reply('ok'));
    await bot.handleInteraction(interaction);
    const { ctx } = seen[0];
    assert.deepEqual([ctx.channel, ctx.externalId, ctx.key, ctx.displayHandle], ['discord', '123456789012345678', 'discord:123456789012345678', 'ada']);
    assert.equal(ctx.requestPhone, undefined, 'Discord cannot share a verified number');
    assert.equal(await ctx.resolveVerifiedPhone(), null);
    await ctx.forgetMessage();
    assert.equal(ctx.raw.guildId, '998877665544332211');
  });
});

describe('buttons', () => {
  it('carry only allowlisted values, styled, in rows of at most 5, at most 5 rows', () => {
    const picks = Array.from({ length: 20 }, (_, i) => ({ label: String(i + 1), value: String(i + 1) }));
    const rows = toComponents([picks, [{ label: 'Confirm', value: 'confirm' }, { label: 'Cancel', value: 'cancel' }, { label: 'Nope', value: 'withdraw all' }]]);
    assert.equal(rows.length, 5);
    assert.ok(rows.every((r) => r.type === 1 && r.components.length <= 5));
    const all = rows.flatMap((r) => r.components);
    assert.ok(all.every((b) => b.style === 5 || isAllowedButtonValue(b.custom_id)));
    assert.equal(all.some((b) => b.custom_id === 'withdraw all'), false);
    const [confirm] = toComponents([[{ label: 'Confirm', value: 'CONFIRM' }, { label: 'Cancel', value: 'cancel' }]])[0].components;
    assert.deepEqual([confirm.custom_id, confirm.style], ['confirm', 3]);
  });

  it('open links only over https', () => {
    const [row] = toComponents([[{ label: 'Open', url: 'https://flizy.app/approve/x' }, { label: 'Bad', url: 'javascript:alert(1)' }, { label: 'Plain', url: 'http://flizy.app' }]]);
    assert.deepEqual(row.components, [{ type: 2, style: 5, label: 'Open', url: 'https://flizy.app/approve/x' }]);
  });

  it('a press removes the buttons, then reaches the router as the same word, answered privately', async () => {
    const press = fakeInteraction({ kind: 'button', customId: 'Confirm' });
    const { bot, seen } = botWith(async (ctx) => ctx.reply('Done.'));
    await bot.handleInteraction(press);
    assert.deepEqual(press.calls[0], ['update', { components: [] }]);
    assert.equal(seen[0].text, 'confirm');
    const follow = press.calls.find((c) => c[0] === 'followUp');
    assert.equal(follow[1].flags, EPHEMERAL);
  });

  it('a value off the allowlist is acknowledged and goes no further', async () => {
    const press = fakeInteraction({ kind: 'button', customId: 'send 100 eth to mallory' });
    const { bot, seen } = botWith();
    await bot.handleInteraction(press);
    assert.equal(seen.length, 0);
    assert.deepEqual(press.calls, [['update', { components: [] }]]);
  });

  it('use the same allowlist as Telegram', () => {
    for (const v of ['confirm', 'cancel', '1', '20', '21', 'buy:edit:abc', 'other']) {
      assert.equal(TelegramBot.isAllowedCallback(v), isAllowedButtonValue(v), v);
    }
  });
});

describe('message splitting', () => {
  it('keeps every character, prefers line breaks, never goes over the limit', () => {
    const text = Array.from({ length: 60 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
    const parts = splitMessage(text);
    assert.ok(parts.length > 1 && parts.every((p) => p.length <= MAX_MESSAGE));
    assert.equal(parts.join('\n'), text);
    assert.deepEqual(splitMessage('short'), ['short']);
  });
});

describe('the code can never post publicly', () => {
  const src = read('lib/discord/bot.js');

  it('every follow-up and every deferral is ephemeral, and nothing posts to a channel', () => {
    assert.equal((src.match(/\.followUp\(/g) || []).length, (src.match(/followUp\(\{ \.\.\.payload, flags: EPHEMERAL \}\)/g) || []).length);
    assert.match(src, /deferReply\(\{ flags: EPHEMERAL \}\)/);
    assert.doesNotMatch(src, /\.channel\b|channels\.fetch|ephemeral:\s*false|createMessage|\.reply\(\{/);
    // The one send outside an interaction: a direct message, to the person a
    // notice is for, opened from their own user (sendToIdentity).
    // replies.send is the ephemeral reply helper above; anything else that sends is a DM.
    assert.equal((src.match(/(?<!replies)\.send\(/g) || []).length, 1);
    assert.match(src, /const dm = await user\.createDM\(\);[\s\S]{0,120}await dm\.send\(\{ content, allowedMentions: NO_MENTIONS \}\);/);
  });

  it('asks Discord for no intents: interactions only, no message content', () => {
    assert.match(src, /new Client\(\{ intents: \[\] \}\)/);
    assert.doesNotMatch(src, /MessageContent|GuildMessages|DirectMessages/);
  });
});

describe('wiring', () => {
  it('pins discord.js exactly, and gives its gateway a ws without the pong flood advisory', () => {
    const pkg = require('../package.json');
    assert.equal(pkg.dependencies['discord.js'], '14.28.1');
    // ws below 8.23.0 can be made to exhaust memory by a flood of pings; the
    // gateway connection is long lived, so discord.js gets its own fixed copy.
    assert.equal(pkg.overrides['@discordjs/ws'].ws, '8.23.0');
    assert.equal(require('../node_modules/@discordjs/ws/node_modules/ws/package.json').version, '8.23.0');
  });

  it('starts like the other bots: schema check, then the client', () => {
    const entry = read('discord-bot.js');
    assert.ok(entry.indexOf('await assertSchema();') < entry.indexOf('await bot.start();'));
    assert.match(entry, /process\.env\.DISCORD_BOT_TOKEN/);
    assert.match(read('deploy/flizy-discord.service'), /ExecStart=\/usr\/bin\/node \/opt\/flizy\/discord-bot\.js/);
  });
});

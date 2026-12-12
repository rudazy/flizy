/**
 * Answering an open question on Discord, which reads no messages.
 *
 * Covers: the {{answer:}} lines render word for word as before on WhatsApp and
 * Telegram, and point at the controls on Discord; the controls exist on Discord
 * only (pick buttons, a menu past 20 or with a decline per row, a button that
 * opens a text box); every value they send is one the router already reads as
 * typed text; the Discord adapter turns a menu pick and a sent text box into
 * that same text; and each flow found sending a typed-reply prompt now gives
 * Discord its controls.
 *
 * Run: node --test test/discordAnswers.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ANSWERS, renderCommands } = require('../lib/commands/render');
const { ASK_KINDS, answerText, isAllowedButtonValue } = require('../lib/chatButtons');
const chat = require('../lib/commands/chat');
const { formatClaimsMenu } = require('../lib/claims');
const { formatRequestsMenu } = require('../lib/paymentRequests');
const { buyPrompt } = require('../lib/buyAmounts');
const { DiscordBot, toComponents, answerModal } = require('../lib/discord/bot');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const wa = { channel: 'whatsapp' };
const tg = { channel: 'telegram' };
const dc = { channel: 'discord' };

describe('the answer lines', () => {
  // The exact text these prompts carried before the marker replaced it.
  const BEFORE = {
    'confirm-send': 'Reply CONFIRM to send, or CANCEL to stop.',
    'confirm-hold': 'Reply CONFIRM to hold the funds, or CANCEL to stop.',
    'confirm-swap': 'Reply CONFIRM to swap, or CANCEL to stop.',
    'pick-claims-cancel': 'Reply with number (1, 2, …) or All\nOr: cancel (close menu)',
    'pick-claims-receive': 'Reply with number (1, 2, …) or All to receive\nOr: cancel (close menu)',
    'pick-requests-pay': 'Reply 1 / 2 / … or All to pay\nOr: decline 1\nOr: cancel (close menu)',
    'pick-requests-cancel': 'Reply 1 / 2 / … or All to cancel\nOr: cancel (close menu)',
  };

  it('render word for word as before on WhatsApp and Telegram', () => {
    assert.deepEqual(Object.keys(ANSWERS).sort(), Object.keys(BEFORE).sort());
    for (const [key, text] of Object.entries(BEFORE)) {
      assert.equal(renderCommands(`{{answer:${key}}}`, 'whatsapp'), text, key);
      assert.equal(renderCommands(`{{answer:${key}}}`, 'telegram'), text, key);
    }
    // A preview line keeps its tail: the whole line is the old one.
    assert.equal(renderCommands('{{answer:confirm-send}} Expires in 5 minutes.', 'whatsapp'), 'Reply CONFIRM to send, or CANCEL to stop. Expires in 5 minutes.');
  });

  it('point at the controls on Discord, never at typing', () => {
    for (const key of Object.keys(ANSWERS)) {
      const line = renderCommands(`{{answer:${key}}}`, 'discord');
      assert.doesNotMatch(line, /\breply\b|Or: /i, key);
      assert.match(line, /below/, key);
    }
  });

  it('leave an unknown key visible, and expand only table phrases', () => {
    assert.equal(renderCommands('{{answer:not-a-key}}', 'discord'), '{{answer:not-a-key}}');
    assert.equal(renderCommands('{{answer:Reply 1}}', 'whatsapp'), '{{answer:Reply 1}}');
  });

  it('come out of the shared menus and previews per channel', () => {
    const claims = [{ to_wa_hint: '2348011111111', amount_eth: '0.01' }, { to_wa_hint: '2348022222222', amount_eth: '0.02' }];
    const menu = formatClaimsMenu(claims, 'outgoing');
    assert.match(renderCommands(menu, 'whatsapp'), /Reply with number \(1, 2, …\) or All\nOr: cancel \(close menu\)$/);
    assert.match(renderCommands(menu, 'discord'), /Pick one below to cancel it, or All\. Cancel closes the menu\.$/);
    const reqs = formatRequestsMenu([{ amount_eth: '0.01', requester_wa: '2348011111111' }, { amount_eth: '0.02', requester_wa: '2348022222222' }], 'incoming');
    assert.match(renderCommands(reqs, 'telegram'), /Reply 1 \/ 2 \/ … or All to pay\nOr: decline 1\nOr: cancel \(close menu\)$/);
    assert.doesNotMatch(renderCommands(reqs, 'discord'), /Reply|Or: /);
  });
});

describe('the controls', () => {
  it('exist on Discord only', () => {
    for (const ctx of [wa, tg]) {
      assert.equal(chat.discordPicks(ctx, 3, { all: true }), undefined);
      assert.equal(chat.discordAsk(ctx, 'amount', 'Enter amount'), undefined);
    }
    assert.equal(chat.withControls(undefined), undefined, 'other channels are called exactly as before');
  });

  it('picks: buttons up to 20 with All and Cancel, a menu past that', () => {
    const rows = chat.discordPicks(dc, 7, { all: true });
    assert.deepEqual(rows.flat().map((b) => b.value), ['1', '2', '3', '4', '5', '6', '7', 'all', 'cancel']);
    assert.ok(rows.length <= 5);
    const twenty = chat.discordPicks(dc, 20, { all: true });
    assert.equal(twenty.length, 5, '4 rows of numbers and the All / Cancel row');
    const long = chat.discordPicks(dc, 30);
    assert.equal(long[0][0].menu, 'Pick one');
    assert.equal(long[0][0].options.length, 25, 'Discord puts at most 25 in a menu');
    assert.deepEqual(long[1].map((b) => b.value), ['cancel']);
  });

  it('a request menu offers pay and decline per row, and no All', () => {
    const rows = chat.discordPicks(dc, 3, { decline: true });
    assert.deepEqual(rows[0][0].options.map((o) => o.value), ['1', '2', '3']);
    assert.deepEqual(rows[1][0].options.map((o) => o.value), ['decline 1', 'decline 2', 'decline 3']);
    assert.deepEqual(rows[2].map((b) => b.value), ['cancel']);
  });

  it('an ask button for an answer no button can hold, with Cancel', () => {
    assert.deepEqual(chat.discordAsk(dc, 'amount', 'Enter amount'), [[{ label: 'Enter amount', ask: 'amount' }, { label: 'Cancel', value: 'cancel' }]]);
    assert.equal(chat.discordAsk(dc, 'password', 'x'), undefined, 'only the kinds in ASK_KINDS');
  });

  it('every value they send is one the router reads as typed text', () => {
    for (const v of ['confirm', 'cancel', 'all', 'save', 'skip', 'decline', '1', '20', '25', 'decline 1', 'decline 25']) {
      assert.equal(isAllowedButtonValue(v), true, v);
    }
    for (const v of ['0', '26', 'decline 26', 'all ', 'ALL', 'send 1 to 0xdead', 'decline all', 'unlock 1234']) {
      assert.equal(isAllowedButtonValue(v), false, v);
    }
    for (const rows of [chat.discordPicks(dc, 25, { all: true, decline: true }), chat.discordPicks(dc, 4, { all: true })]) {
      for (const b of rows.flat()) {
        const values = b.options ? b.options.map((o) => o.value) : [b.value];
        for (const v of values) assert.equal(isAllowedButtonValue(v), true, v);
      }
    }
  });

  it('the buy prompt gives Discord an Other amount box, and Telegram what it had', () => {
    const base = { symbol: 'MOON', address: '0x' + '1'.repeat(40), amounts: ['0.01', '0.05'], withButtons: true };
    const tgPrompt = buyPrompt(base);
    assert.deepEqual(tgPrompt.lines, ['Buy MOON with ETH.', 'Tap an amount, or type your own.']);
    assert.ok(!tgPrompt.buttons.flat().some((b) => b.ask));
    const dcPrompt = buyPrompt({ ...base, ownAmountBox: true });
    assert.deepEqual(dcPrompt.lines, ['Buy MOON with ETH.', 'Tap an amount, or enter your own.']);
    assert.ok(dcPrompt.buttons.flat().some((b) => b.ask === 'amount' && b.label === 'Other amount'));
    assert.ok(dcPrompt.buttons.length <= 5);
  });
});

describe('the Discord adapter', () => {
  it('renders an ask button, a menu alone in its row, and drops what it does not know', () => {
    const out = toComponents([
      [{ label: 'Enter amount', ask: 'amount' }, { label: 'Cancel', value: 'cancel' }, { label: 'x', ask: 'password' }],
      [{ menu: 'Pick one', options: [{ label: '1', value: '1' }, { label: 'bad', value: 'send 1 to x' }, { label: '1', value: '1' }] }],
    ]);
    assert.deepEqual(out[0].components.map((c) => c.custom_id), ['ask:amount', 'cancel']);
    assert.equal(out[1].components.length, 1);
    const menu = out[1].components[0];
    assert.equal(menu.type, 3);
    assert.equal(menu.custom_id, 'pick');
    assert.deepEqual(menu.options, [{ label: '1', value: '1' }], 'disallowed and duplicate values dropped');
  });

  it('the text box fits Discord limits and names its kind', () => {
    for (const kind of Object.keys(ASK_KINDS)) {
      const m = answerModal(kind);
      assert.equal(m.custom_id, `answer:${kind}`);
      assert.ok(m.title.length <= 45, kind);
      const input = m.components[0].components[0];
      assert.equal(input.type, 4);
      assert.ok(input.label.length <= 45, kind);
      assert.ok(input.placeholder.length <= 100, kind);
      assert.equal(input.max_length, 300);
    }
  });

  it('a bare name in the Who box is that @name; other answers pass as entered', () => {
    assert.equal(answerText('recipient', 'ada'), '@ada');
    assert.equal(answerText('recipient', '@ada'), '@ada');
    assert.equal(answerText('recipient', '622412799'), '622412799');
    assert.equal(answerText('amount', 'ada'), 'ada');
  });

  function bot() {
    const handled = [];
    const router = { handle: async (ctx, text) => { handled.push(text); await ctx.reply('ok'); } };
    const b = new DiscordBot({ token: 't', router, refreshHandle: async () => {}, log: { error() {}, info() {} }, wiring: { registerChannelSender() {}, startOutboxDrain() {}, startApprovalWatcher() {} } });
    return { b, handled };
  }
  function interaction(extra) {
    const calls = [];
    return {
      calls,
      user: { id: '123456789012345678', username: 'ada', bot: false },
      guildId: null,
      channelId: null,
      isChatInputCommand: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      update: async (p) => calls.push(['update', p]),
      showModal: async (m) => calls.push(['showModal', m]),
      deferReply: async (p) => calls.push(['deferReply', p]),
      editReply: async (p) => calls.push(['editReply', p]),
      followUp: async (p) => {
        calls.push(['followUp', p]);
        return { id: 'm1' };
      },
      ...extra,
    };
  }

  it('an ask button opens its text box and leaves the message as it was', async () => {
    const { b, handled } = bot();
    const i = interaction({ isButton: () => true, customId: 'ask:amount' });
    await b.handleInteraction(i);
    assert.deepEqual(i.calls.map((c) => c[0]), ['showModal']);
    assert.equal(i.calls[0][1].custom_id, 'answer:amount');
    assert.deepEqual(handled, []);
  });

  it('a menu pick reaches the router as the typed word', async () => {
    const { b, handled } = bot();
    const i = interaction({ isStringSelectMenu: () => true, customId: 'pick', values: ['decline 2'] });
    await b.handleInteraction(i);
    assert.equal(i.calls[0][0], 'update');
    assert.deepEqual(handled, ['decline 2']);
  });

  it('a pick from another menu, or a value no button could send, goes nowhere', async () => {
    for (const extra of [{ customId: 'other', values: ['1'] }, { customId: 'pick', values: ['send 1 to 0xdead'] }]) {
      const { b, handled } = bot();
      const i = interaction({ isStringSelectMenu: () => true, ...extra });
      await b.handleInteraction(i);
      assert.deepEqual(handled, []);
    }
  });

  it('a sent text box reaches the router as typed text, from the private reply', async () => {
    const { b, handled } = bot();
    const i = interaction({
      isModalSubmit: () => true,
      isFromMessage: () => true,
      customId: 'answer:recipient',
      fields: { getTextInputValue: (id) => (id === 'text' ? '  ada  ' : '') },
    });
    await b.handleInteraction(i);
    assert.equal(i.calls[0][0], 'update', 'the question\'s buttons are cleared');
    assert.deepEqual(handled, ['@ada']);
  });

  it('a text box of an unknown kind, or empty, is answered without reaching the router', async () => {
    for (const extra of [{ customId: 'answer:password', fields: { getTextInputValue: () => '0.01' } }, { customId: 'answer:amount', fields: { getTextInputValue: () => '   ' } }]) {
      const { b, handled } = bot();
      const i = interaction({ isModalSubmit: () => true, isFromMessage: () => false, ...extra });
      await b.handleInteraction(i);
      assert.deepEqual(handled, []);
      assert.equal(i.calls[0][0], 'deferReply');
      assert.ok(i.calls.some((c) => c[0] === 'editReply' && /Not a Flizy command/.test(c[1].content)), 'answered, not left spinning');
    }
  });

});

describe('every flow that asked for a typed reply gives Discord its controls', () => {
  const router = read('lib/router.js');
  const claims = read('lib/handlers/claims.js');

  it('menus: claims, requests, trade direction', () => {
    assert.match(claims, /formatClaimsMenu\(claims, 'outgoing'\), withControls\(discordPicks\(ctx, claims\.length, \{ all: true \}\)\)/);
    assert.match(claims, /formatClaimsMenu\(claims, 'incoming'\), withControls\(discordPicks\(ctx, claims\.length, \{ all: true \}\)\)/);
    assert.match(router, /formatRequestsMenu\(rows, 'incoming'\), withControls\(discordPicks\(ctx, rows\.length, \{ decline: true \}\)\)/);
    assert.match(router, /formatRequestsMenu\(rows, 'outgoing', bills\), withControls\(discordPicks\(ctx, rows\.length, \{ all: true \}\)\)/);
    assert.match(router, /'Reply 1 or 2, or: cancel',\n {4}\]\.join\('\\n'\),\n {4}withControls\(discordPicks\(ctx, options\.length\)\)/);
  });

  it('typed answers: an amount or a name in a text box', () => {
    const asks = (router.match(/discordAsk\(ctx, 'amount', 'Enter amount'\)/g) || []).length;
    assert.ok(asks >= 5, `token amount, its re-ask, pay code, pot, request in ETH: ${asks}`);
    assert.equal((router.match(/discordAsk\(ctx, 'recipient', 'Enter who'\)/g) || []).length, 2, 'who to pay, and its re-ask');
    assert.equal((router.match(/discordAsk\(ctx, 'amounts', 'Enter amounts'\)/g) || []).length, 2, 'buy amounts after Edit, and after a bad list');
    assert.match(router, /\{ label: 'Pay part', ask: 'amount' \}/);
  });

  it('yes or no: save / skip, and Cancel beside the PIN link', () => {
    assert.match(router, /\{ label: 'Save', value: 'save' \}, \{ label: 'Skip', value: 'skip' \}/);
    assert.match(router, /\{ label: 'Enter PIN', url \}, \{ label: 'Cancel', value: 'cancel' \}/);
  });

  it('every new branch is Discord only: Telegram keeps its typed wording', () => {
    // usesSlashCommands is true on Telegram too; its three uses are the
    // unknown-command replies (the third for a bare PIN-length number that is
    // not taken for a PIN), right for both.
    assert.equal((router.match(/usesSlashCommands\(ctx\)/g) || []).length, 3);
    assert.doesNotMatch(claims, /usesSlashCommands\(ctx\)/);
    assert.doesNotMatch(read('lib/reservesChat.js'), /usesSlashCommands\(ctx\)/);
  });
});

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function libFiles(dir = 'lib') {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...libFiles(rel));
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

// The loops that move money. Their files carry exactly one heartbeat line, in
// the loop's finally block; they are registered from index.js instead.
const MONEY_LOOPS = [
  { file: 'lib/limitOrders.js', name: 'limit-orders', rel: './heartbeat', constant: /const WATCH_INTERVAL_MS = ([^;]+);/ },
  { file: 'lib/reconcile.js', name: 'reconciler', rel: './heartbeat', constant: /const TICK_MS = ([^;]+);/ },
  { file: 'lib/claimExpiry.js', name: 'claim-expiry', rel: './heartbeat', constant: /const TICK_MS = ([^;]+);/ },
  { file: 'lib/custody/approvals.js', name: 'passkey-approvals', rel: '../heartbeat', constant: /function startApprovalWorker\(\{ supabase, provider, intervalMs = ([^ }]+) \}\)/ },
  { file: 'lib/api/payoutWorker.js', name: 'api-payouts', rel: '../heartbeat', constant: /const INTERVAL_MS = ([^;]+);/ },
  { file: 'lib/api/paymentWatcher.js', name: 'payment-watcher', rel: '../heartbeat', constant: /const INTERVAL_MS = ([^;]+);/ },
];

const evalNumber = (expr) => Number(Function(`"use strict"; return (${expr});`)());

describe('heartbeat wiring', () => {
  it('every timer loop in lib/ records its ticks', () => {
    const loops = libFiles().filter((f) => /setInterval\(/.test(read(f)) && f !== 'lib/heartbeat.js');
    assert.ok(loops.length >= 14, `found ${loops.length} loop files`);
    for (const f of loops) {
      assert.match(read(f), /markTick\(/, `${f} starts a setInterval loop but never calls markTick`);
    }
  });

  it('every marked loop is registered, in its own file or from index.js', () => {
    const index = read('index.js');
    for (const f of libFiles()) {
      const src = read(f);
      for (const m of src.matchAll(/markTick\((['`])([^'`]+)\1\)/g)) {
        const name = m[2];
        const quoted = `${m[1]}${name}${m[1]}`;
        const registered = src.includes(`registerLoop(${quoted}`) || index.includes(`registerLoop('${name}'`);
        assert.ok(registered, `${f}: markTick(${quoted}) has no registerLoop`);
      }
    }
  });

  for (const loop of MONEY_LOOPS) {
    it(`${loop.file}: the only heartbeat code is one markTick line in the loop's finally block`, () => {
      const src = read(loop.file);
      const line = `require('${loop.rel}').markTick('${loop.name}');`;
      assert.equal(src.split('heartbeat').length - 1, 1, 'heartbeat appears exactly once');
      assert.equal(src.split(line).length - 1, 1);
      // The finally block is the old single statement plus the new line, nothing else.
      assert.match(src, new RegExp(`\\} finally \\{\\n      running = false;\\n      ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n    \\}`));
      assert.doesNotMatch(src, /registerLoop/);
    });

    it(`${loop.name} is registered from index.js with the worker's own interval`, () => {
      const m = loop.constant.exec(read(loop.file));
      assert.ok(m, `interval constant found in ${loop.file}`);
      const reg = new RegExp(`registerLoop\\('${loop.name}', ([^)]+)\\);`).exec(read('index.js'));
      assert.ok(reg, `index.js registers ${loop.name}`);
      assert.equal(evalNumber(reg[1]), evalNumber(m[1]));
    });
  }

  it('the WhatsApp heartbeat reads the live socket state', () => {
    const index = read('index.js');
    assert.match(index, /const \{ Client, LocalAuth, WAState \} = require\('whatsapp-web\.js'\);/);
    assert.match(index, /envName: 'HEARTBEAT_URL_WHATSAPP'/);
    assert.match(index, /stateRead = client\.getState\(\)\.finally\(/);
    assert.match(index, /const state = await stateRead;\s+return state === WAState\.CONNECTED \? \{ ok: true \}/);
    // A read still hanging from an earlier beat is not repeated.
    assert.match(index, /if \(stateRead\) return \{ ok: false, reason: 'whatsapp state read still pending' \};/);
    // Started before initialize, which does not return until the session ends.
    assert.ok(index.indexOf("service: 'whatsapp'") < index.indexOf('await client.initialize();'));
  });

  it('the Telegram heartbeat needs an authenticated getMe and a recent long poll', () => {
    const entry = read('telegram.js');
    assert.match(entry, /envName: 'HEARTBEAT_URL_TELEGRAM'/);
    assert.match(entry, /await bot\.api\.getMe\(\);/);
    assert.match(entry, /const pollWindowMs = config\.telegramPollTimeoutSec \* 1000 \+ 60_000;/);
    assert.match(entry, /Date\.now\(\) - bot\.lastPollOkAt <= pollWindowMs/);
    assert.ok(entry.indexOf("service: 'telegram'") < entry.indexOf('await bot.start();'));
    // The one line in the poll loop: stamped only after getUpdates answered.
    assert.match(read('lib/telegram/bot.js'), /const updates = await this\.api\.getUpdates\(\{\n\s+offset: this\.offset,\n\s+timeoutSec: this\.pollTimeoutSec,\n\s+\}\);\n\s+this\.lastPollOkAt = Date\.now\(\);/);
  });

  it('the Discord heartbeat needs a ready client on a Ready gateway', () => {
    const entry = read('discord-bot.js');
    assert.match(entry, /envName: 'HEARTBEAT_URL_DISCORD'/);
    assert.match(entry, /client\.isReady\(\) && client\.ws\.status === Status\.Ready/);
    assert.ok(entry.indexOf("service: 'discord'") < entry.indexOf('await bot.start();'));
  });

  it('the ping URLs are server-only names, documented empty', () => {
    const example = read('.env.example');
    for (const name of ['HEARTBEAT_URL_WHATSAPP', 'HEARTBEAT_URL_TELEGRAM', 'HEARTBEAT_URL_DISCORD']) {
      assert.match(example, new RegExp(`^${name}=$`, 'm'));
    }
    const scan = [...libFiles(), 'index.js', 'telegram.js', 'discord-bot.js', '.env.example'];
    for (const f of scan) assert.doesNotMatch(read(f), /NEXT_PUBLIC_HEARTBEAT/, f);
  });
});

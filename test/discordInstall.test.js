/**
 * Adding Flizy to Discord from the site (D4).
 *
 * Covers: the server link puts the bot in the server with no permissions
 * asked; the personal link installs commands to the person only; a client id
 * that is not a Discord id, or any other target, gives no link; the route only
 * redirects to discord.com and answers 400 and 503 otherwise; the Chat apps
 * panel and How it works link to it, in English and Indonesian; and nothing
 * on the page promises per-server networks, which are not built yet.
 *
 * Run: node --test test/discordInstall.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ID = '1300000000000000001';

let D;
let T;
before(async () => {
  D = await import('../web/lib/discordInstall.ts');
  T = await import('../web/lib/i18n/accountTabs.ts');
});

describe('the install links', () => {
  it('to a server: the bot joins, with commands, asking for no permissions', () => {
    const url = new URL(D.discordInstallUrl('server', ID));
    assert.equal(url.origin + url.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(url.searchParams.get('client_id'), ID);
    assert.equal(url.searchParams.get('scope'), 'applications.commands bot');
    assert.equal(url.searchParams.get('integration_type'), '0');
    assert.equal(url.searchParams.get('permissions'), null, 'no permissions: replies go through interactions');
  });

  it('to the person: commands only, installed to their account', () => {
    const url = new URL(D.discordInstallUrl('account', ID));
    assert.equal(url.searchParams.get('scope'), 'applications.commands');
    assert.equal(url.searchParams.get('integration_type'), '1');
  });

  it('no link without a real Discord id, or for any other target', () => {
    for (const bad of [undefined, '', 'abc', '123', `${ID}&redirect_uri=https://evil.example`, ' ']) {
      assert.equal(D.discordInstallUrl('server', bad), null, String(bad));
    }
    for (const to of ['guild', 'SERVER', '', null, undefined]) assert.equal(D.discordInstallUrl(to, ID), null, String(to));
    assert.equal(D.discordInstallUrl('server', ` ${ID} `), D.discordInstallUrl('server', ID), 'trims');
  });
});

describe('the route', () => {
  const src = read('web/app/api/discord/add/route.ts');

  it('redirects only to the link built from the configured client id', () => {
    assert.match(src, /discordInstallUrl\(to, process\.env\.DISCORD_OAUTH_CLIENT_ID\)/);
    assert.match(src, /return NextResponse\.redirect\(url, 302\);/);
    assert.doesNotMatch(src, /searchParams\.get\('(url|redirect|next|return)/, 'no caller-chosen destination');
  });

  it('answers 400 for another target and 503 while Discord is not configured', () => {
    assert.match(src, /if \(to !== 'server' && to !== 'account'\) \{\s*return NextResponse\.json\(\{ error: 'Choose server or account\.' \}, \{ status: 400 \}\);/);
    assert.match(src, /if \(!url\) return NextResponse\.json\(\{ error: 'Adding Flizy to Discord is not available right now\.' \}, \{ status: 503 \}\);/);
  });
});

describe('where people find it', () => {
  it('the Chat apps panel offers both, then how to link', () => {
    const panel = read('web/components/AccountConnections.tsx');
    assert.match(panel, /href="\/api\/discord\/add\?to=server"/);
    assert.match(panel, /href="\/api\/discord\/add\?to=account"/);
    assert.match(panel, /t\('acct\.chat\.discordLink', \{ command: '\/link CODE' \}\)/);
  });

  it('in English and Indonesian', () => {
    for (const key of ['acct.chat.discordText', 'acct.chat.discordServer', 'acct.chat.discordAccount', 'acct.chat.discordLink']) {
      assert.ok(T.accountTabsEn[key], `en ${key}`);
      assert.ok(T.accountTabsId[key] && T.accountTabsId[key] !== T.accountTabsEn[key], `id ${key}`);
    }
    assert.match(T.accountTabsEn['acct.chat.discordLink'], /\{command\}/);
    assert.match(T.accountTabsId['acct.chat.discordLink'], /\{command\}/);
  });

  it('How it works explains it, and promises nothing not built yet', () => {
    const page = read('web/app/how-it-works/page.tsx');
    const section = page.slice(page.indexOf('<section id="discord"'), page.indexOf('</section>', page.indexOf('<section id="discord"')));
    assert.match(section, /href="\/api\/discord\/add\?to=server"/);
    assert.match(section, /only you see your\s+commands and the replies/);
    assert.doesNotMatch(section, /network/i, 'per-server networks are not built yet');
  });

  it('How it works tells server admins how to keep Flizy in one channel', () => {
    const page = read('web/app/how-it-works/page.tsx');
    const section = page.slice(page.indexOf('<section id="discord"'), page.indexOf('</section>', page.indexOf('<section id="discord"')));
    assert.match(section, /Keep Flizy in one channel/);
    assert.match(section, /Server Settings, then Integrations, then Flizy/);
    assert.match(section, /turn off All Channels/);
    // Honest about the limit: a personal install is not bound by server settings.
    assert.match(section, /added Flizy to their own account can still use it anywhere/);
  });
});

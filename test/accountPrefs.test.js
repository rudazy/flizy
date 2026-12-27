/**
 * Account Pay me, Language and Country slides: what they may offer and print.
 *
 * Run: node --test test/accountPrefs.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const WEB = path.join(__dirname, '..', 'web');
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');
const PAY = read('components/PayIdentity.tsx');
const PREFS = read('components/AccountPrefs.tsx');
const PAGE = read('app/dashboard/account/page.tsx');
// The English a key shows, as written in the payer catalog.
const PAYER = read('lib/i18n/payer.ts');

describe('Pay me', () => {
  it('prints the QR and the Flizy number only, never the username or the link', () => {
    assert.match(PAY, /<div className="relative grid gap-3 sm:grid-cols-2 print:hidden">\s*\{username \? <Field label=\{t\('account\.username'\)\}/);
    assert.match(PAY, /<div className="print:hidden">\s*<PrefHero/);
    assert.match(PAY, /print:bg-white/);
  });

  it('the QR still encodes the permanent code link, not the username link', () => {
    assert.match(PAY, /QR\.toCanvas\(canvas, qrUrl,/);
    assert.match(PAGE, /<PayIdentity url=\{data\.pay\.url\} qrUrl=\{data\.pay\.qrUrl\} code=\{data\.pay\.code\} username=\{data\.pay\.username\} \/>/);
  });

  it('a long ask link truncates instead of pushing the card and its copy button off a phone screen', () => {
    // A plain grid column grows to its longest line; minmax(0,1fr) holds it to the card.
    assert.match(PAY, /<div className="relative grid grid-cols-\[minmax\(0,1fr\)\] gap-4 px-4 pb-5 sm:px-5">/);
    assert.match(PAY, /<div className="relative grid min-w-0 grid-cols-\[minmax\(0,1fr\)\] gap-4 overflow-hidden rounded-\[16px\]/);
    // The link text itself truncates inside its row.
    assert.match(PAY, /className=\{`m-0 mt-1 truncate font-sans/);
  });

  it('the ask link row is always there, so typing never moves the copy button', () => {
    // Rendered whatever is typed: no {ask ? ... : null} around it.
    assert.doesNotMatch(PAY, /\{ask \? \(\s*<div className="relative min-w-0">/);
    assert.match(PAY, /<div className="relative min-w-0">\s*<Field\s+label=\{t\('payMe\.askLink'\)\}\s+value=\{ask \? ask\.replace\(\/\^https\?:\\\/\\\/\/, ''\) : t\('payMe\.askEmpty'\)\}/);
    assert.match(PAYER, /'payMe\.askLink': 'Link for this ask',/);
    assert.match(PAYER, /'payMe\.askEmpty': 'Enter an amount to get your link',/);
    assert.match(PAY, /copyValue=\{ask \?\? ''\}/);
    assert.match(PAY, /disabled=\{!ask\}/);
    // Off until there is a link, and it copies in in-app browsers that refuse the async clipboard.
    assert.match(PAY, /if \(disabled \|\| !value\) return;/);
    assert.match(PAY, /ok = copyFallback\(value\);/);
  });
});

describe('Language', () => {
  it('offers only the languages the site is translated into', () => {
    assert.match(PREFS, /\{LOCALES\.map\(\(code\) =>/);
    const face = /const LANGUAGE_FACE: Record<LocaleCode, \{ iso: string; english: string \}> = \{([\s\S]*?)\};/.exec(PREFS);
    assert.ok(face, 'LANGUAGE_FACE');
    assert.deepEqual([...face[1].matchAll(/^\s*([a-z]{2}):/gm)].map((m) => m[1]), ['en', 'ko', 'zh', 'id']);
  });

  it('every new label is translated in every locale', () => {
    const messages = read('lib/i18n/messages.ts');
    for (const key of ['account.preferences', 'account.languageCurrent']) {
      assert.equal(messages.split(`'${key}':`).length - 1, 4, key);
    }
  });
});

describe('Indonesian', () => {
  let L;
  let M;
  before(async () => {
    L = await import(pathToFileURL(path.join(WEB, 'lib', 'locale.ts')).href);
    M = await import(pathToFileURL(path.join(WEB, 'lib', 'i18n', 'messages.ts')).href);
  });

  it('is offered under its own name, after the existing languages', () => {
    assert.deepEqual([...L.LOCALES], ['en', 'ko', 'zh', 'id']);
    assert.equal(L.LOCALE_LABELS.id, 'Bahasa Indonesia');
    assert.equal(L.isLocaleCode('id'), true);
  });

  it('reads id and regional id tags as Indonesian', () => {
    for (const raw of ['id', 'ID', 'id-ID', 'id_ID']) assert.equal(L.normalizeLocale(raw), 'id', raw);
  });

  it('leaves English the default for anything unchosen or unknown', () => {
    assert.equal(L.DEFAULT_LOCALE, 'en');
    for (const raw of [undefined, null, '', 'fr', 'ms', 'in', 'idx', 'jv-ID']) assert.equal(L.normalizeLocale(raw), 'en', String(raw));
  });

  it('has its own text for every key, not the English fallback', () => {
    // The same word in Indonesian: Email, Total, Testnet, NFT, Status, Volume, POOL, and the
    // trading and crypto terms Limit, Slippage, Pool, Token, Cashback, Airdrop, On-chain, Copy Trade,
    // Trending and Chain that Indonesian apps use as they are, and brand names (WhatsApp, Telegram).
    const same = new Set([
      // The same word in Indonesian.
      'business.profile.logo',
      'receiptPage.status',
      'auth.signup.email',
      'auth.login.email',
      'pay.total',
      'passkey.testnet',
      'nfts.one',
      'history.filter.nft',
      'history.title.nft',
      'history.statusLabel',
      'scan.volume',
      'scan.kind.pool',
      'scan.kind.nft',
      'swap.limit',
      'swap.slippage',
      'lp.poolLine',
      // BF, the business fee's short form, is the same in every language (explained on Docs).
      'history.businessFeeLabel',
      'ammora.tokenWord',
      'ammora.tokenField',
      'rewards.filter.cashback',
      'tasks.cat.airdrop',
      'tasks.cat.onchain',
      'tokens.filter.copy',
      'tokens.filter.trending',
      'token.pool',
      'token.chain',
      'copy.heroTitle',
      'copy.slippage',
      'copy.trading',
      'copy.minimum',
      'task.status',
      'new.chip.wl',
      'proj.handlePh',
      'proj.link.x',
      'proj.link.telegram',
      'proj.link.github',
      'proj.banner',
      'acct.tab.pin',
      'acct.sec.legal',
      'acct.sess.kind.tablet',
      'acct.prof.tag.global',
      'acct.prof.totalVolume',
      'acct.prof.email',
      'acct.prof.username',
      'acct.prof.bio',
      'place.pin',
      'home.go.chatApps',
    ]);
    for (const key of Object.keys(M.en)) {
      const text = M.t('id', key);
      assert.ok(text && text !== key, key);
      if (!same.has(key)) assert.notEqual(text, M.en[key], key);
    }
  });

  it('keeps placeholders and uses no long dashes', () => {
    assert.match(M.t('id', 'account.usernameCooldown', { date: '1 Des 2026' }), /setelah 1 Des 2026\.$/);
    for (const key of Object.keys(M.en)) {
      const text = M.t('id', key);
      assert.equal(/[\u2013\u2014]/.test(text), false, key);
    }
  });

  it('the language API accepts id and names it in the error', () => {
    const route = read('app/api/account/locale/route.ts');
    assert.match(route, /Use en, ko, zh, or id\./);
  });
});

describe('Country', () => {
  it('lists every supported country, searchable, with no default first', () => {
    assert.match(PREFS, /const rows = SITE_PHONE_COUNTRIES\.map\(/);
    assert.match(PREFS, /\[\.\.\.\(query\.trim\(\) \? \[\] : \[null\]\), \.\.\.countries\.filter\(\(c\) => matches\(c, query\)\)\]/);
    assert.match(PREFS, /role="listbox"/);
    assert.match(PREFS, /aria-activedescendant=/);
  });

  it('saves through the existing calling code route', () => {
    assert.match(PAGE, /onSave=\{\(\) => void setDefaultCallingCode\(countryIso\)\}/);
  });
});

describe('Art', () => {
  it('the hero art ships with the site', () => {
    for (const f of ['language-globe.webp', 'country-globe.webp']) {
      const file = path.join(WEB, 'public', 'account', f);
      assert.ok(fs.existsSync(file), f);
      assert.ok(fs.statSync(file).size < 60_000, `${f} is small`);
    }
  });
});

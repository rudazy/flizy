/**
 * Indonesian covers every English key, keeps its placeholders, and uses the
 * money glossary (web/lib/i18n/glossary.ts). A key added in English without
 * Indonesian fails here, so the gap cannot come back.
 *
 * Run: node --test test/i18nCoverage.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const I18N = path.join(__dirname, '..', 'web', 'lib', 'i18n');
const slots = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('Indonesian coverage', () => {
  let M;
  let G;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    G = await import(pathToFileURL(path.join(I18N, 'glossary.ts')).href);
  });

  it('has every English key, and no key English does not have', () => {
    const en = Object.keys(M.en);
    const id = Object.keys(M.id);
    assert.deepEqual(en.filter((key) => !Object.hasOwn(M.id, key)), []);
    assert.deepEqual(id.filter((key) => !Object.hasOwn(M.en, key)), []);
    for (const key of en) assert.ok(String(M.id[key]).trim(), `${key} is empty`);
  });

  it('keeps every placeholder', () => {
    for (const key of Object.keys(M.en)) assert.deepEqual(slots(M.id[key]), slots(M.en[key]), key);
  });

  it('uses one term for each money word', () => {
    const off = [];
    // Placeholders such as {fee} are values, not words.
    const words = (s) => s.replace(/\{\w+\}/g, '');
    for (const key of Object.keys(M.en)) {
      for (const g of G.MONEY_GLOSSARY) {
        if (g.englishForms.test(words(M.en[key])) && !g.indonesianForms.test(words(M.id[key]))) off.push(`${key}: "${g.english}" needs "${g.indonesian}"`);
      }
    }
    assert.deepEqual(off, []);
  });

  it('carries the reviewed wording', () => {
    assert.equal(M.id['home.go'], 'Aksi cepat');
    assert.equal(M.id['account.background'], 'Latar tampilan');
    assert.doesNotMatch(M.id['account.backgroundHint'], /latar belakang/i);
    assert.match(M.id['account.languageHelper'], /sampai terjemahan obrolan tersedia\.$/);
  });
});

describe('translated screens text', () => {
  const fs = require('fs');
  const WEB = path.join(__dirname, '..', 'web');
  /** A line of JSX text (a word or more, alone or before an icon), or a quoted English sentence the screen writes itself. */
  const ENGLISH =
    /^\s+[A-Z][a-z]+(?: [A-Za-z@{}'.]+)+[.!?]?$|^\s+[A-Z][a-z]{2,}$|^\s+[A-Z][a-z]+(?: [a-z]+)+ <[A-Z]|>\s*[A-Z][a-z]+ [a-z][^<{]*<|(?:aria-label|title|placeholder|label)="[A-Za-z]|'[A-Z][a-z]+ [a-z]+[^']*\.'/;
  // Brand and network names and PIN (the same word in Indonesian), the bot command, the bot's own
  // English lines the screens match on, and tab metadata (a link preview reads English).
  const ALLOWED = /FLIZY|SIMPLE\. SOCIAL\. GLOBAL\.|flizy claim|UNLOCK_WINDOW = |UNLINK_LINE = |already on your account|': 'copy\.paste\.|="(PIN|WhatsApp|Telegram|X \(Twitter\)|https:\/\/|email@example\.com|you@example\.com)"|pageMetadata\(|^\s+(Telegram|WhatsApp|Sepolia)$/;
  const FILES = [
    'app/checkout/[id]/page.tsx',
    'components/CheckoutPay.tsx',
    'components/CheckoutAccountPay.tsx',
    'app/claim/[token]/page.tsx',
    'components/ClaimEmailVerify.tsx',
    'components/ShareClaimCard.tsx',
    'app/a/[token]/ApprovalForm.tsx',
    'components/ApprovePayment.tsx',
    'components/ReceiptCard.tsx',
    'app/dashboard/received/page.tsx',
    'components/PayIdentity.tsx',
    'app/dashboard/page.tsx',
    'components/FirstSteps.tsx',
    'components/TrendingTokens.tsx',
    'app/dashboard/wallet/page.tsx',
    'app/dashboard/history/page.tsx',
    'components/WalletBalances.tsx',
    'components/SavingsButton.tsx',
    'components/WalletNfts.tsx',
    'components/WalletOffers.tsx',
    'components/WalletEarnings.tsx',
    'components/AddTokenSheet.tsx',
    'components/ActivityPanels.tsx',
    'components/FaucetPanel.tsx',
    'components/WalletScan.tsx',
    'components/ComingSoon.tsx',
    'components/CopyButton.tsx',
    'app/dashboard/swap/page.tsx',
    'components/AmmoraSwapPanel.tsx',
    'components/PinField.tsx',
    'components/BusinessAccountPanel.tsx',
    'app/dashboard/business/page.tsx',
    'components/MerchantRequests.tsx',
    'components/MerchantRequestView.tsx',
    'components/RewardsPanel.tsx',
    'app/dashboard/explore/page.tsx',
    'components/ExploreTokens.tsx',
    'components/TokenDetail.tsx',
    'components/TokenChart.tsx',
    'components/TokenTradeSheet.tsx',
    'components/AmmoraTokens.tsx',
    'components/CopyTradePanel.tsx',
    'components/TaskCard.tsx',
    'components/TaskActions.tsx',
    'components/TaskSubmitForm.tsx',
    'app/tasks/[ref]/page.tsx',
    'app/dashboard/explore/new/page.tsx',
    'app/dashboard/explore/[ref]/review/page.tsx',
    'components/AccountProjects.tsx',
    'components/ProjectPage.tsx',
    'components/ProjectWorkspace.tsx',
    'components/ProjectLeaderboard.tsx',
    'components/AccountPrefs.tsx',
    'components/AccountConnections.tsx',
    'components/LinkedAccounts.tsx',
    'components/AccountSecurity.tsx',
    'components/SecureWalletPanel.tsx',
    'app/dashboard/account/page.tsx',
    'components/AccountProfile.tsx',
    'components/OwnWalletPanel.tsx',
    'components/AccountClosureSheet.tsx',
    'components/AppTopBar.tsx',
    'components/NoticeBell.tsx',
    'components/SiteSearch.tsx',
    'components/PasswordField.tsx',
    'app/login/LoginForm.tsx',
    'components/SiteHeader.tsx',
    'components/DashboardGate.tsx',
  ];
  for (const file of FILES) {
    it(`${file} writes no English of its own`, () => {
      const lines = fs
        .readFileSync(path.join(WEB, file), 'utf8')
        .split(/\r?\n/)
        .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line));
      assert.deepEqual(lines.filter((line) => ENGLISH.test(line) && !ALLOWED.test(line)), []);
    });
  }
});

describe('payer screens layout', () => {
  it('lets the receipt buttons wrap, so a longer language never clips them at 360px', () => {
    const card = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'components', 'ReceiptCard.tsx'), 'utf8');
    const row = card.slice(card.indexOf('<div className="mt-6 grid grid-cols-3'), card.indexOf('<div className="mt-5 grid grid-cols-5'));
    assert.doesNotMatch(row, /whitespace-nowrap/);
    assert.equal((row.match(/text-center leading-tight/g) || []).length, 3);
  });

  it('holds the Ammora launches column to the screen, so its pill rows scroll', () => {
    const list = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'components', 'AmmoraTokens.tsx'), 'utf8');
    assert.ok(list.includes('<div className="grid grid-cols-[minmax(0,1fr)] gap-[12px]">'));
  });

  it('holds the Balances cards to the screen, so a longer subtitle truncates', () => {
    const balances = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'components', 'WalletBalances.tsx'), 'utf8');
    assert.ok(balances.includes('<div className="grid grid-cols-[minmax(0,1fr)] gap-[12.5px]">'));
  });
});

describe('Business and Rewards words match what the server says', () => {
  let M;
  let B;
  let T;
  const R = require('../lib/rewardsView.js');
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    B = await import(pathToFileURL(path.join(I18N, 'business.ts')).href);
    T = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'businessTerms.ts')).href);
  });

  it('translates the business terms of the current version, line for line', () => {
    // A new version of the terms fails here until its translation is written.
    assert.equal(B.BUSINESS_TERMS_TRANSLATED, T.BUSINESS_TERMS_VERSION);
    T.BUSINESS_TERMS.forEach((line, i) => assert.equal(M.en[`business.term.${i + 1}`], line, `term ${i + 1}`));
    T.BUSINESS_TERM_HEADINGS.forEach((heading, i) => assert.equal(M.en[`business.heading.${i + 1}`], heading, `heading ${i + 1}`));
    assert.equal(M.en[`business.term.${T.BUSINESS_TERMS.length + 1}`], undefined);
  });

  it('words rewards as lib/rewardsView.js does', () => {
    assert.equal(M.en['rewards.note'], R.TESTNET_NOTE);
    assert.equal(M.en['rewards.howToEarn'], R.HOW_TO_EARN);
    assert.equal(M.en['rewards.cashSwap'], R.entryLabel({ kind: 'cashback' }, 'swap'));
    assert.equal(M.en['rewards.cashPayment'], R.entryLabel({ kind: 'cashback' }, 'payment'));
    assert.equal(M.en['rewards.referral'], R.entryLabel({ kind: 'referral' }));
    assert.equal(M.t('en', 'rewards.referralFrom', { who: '@ana' }), R.entryLabel({ kind: 'referral' }, null, 'ana'));
    assert.equal(M.en['rewards.business'], R.entryLabel({ kind: 'merchant' }));
    assert.equal(M.en['rewards.adjustment'], R.entryLabel({ kind: 'other' }));
  });
});

describe('Explore words match lib/tokenDiscovery.ts and lib/priceSeries.ts', () => {
  let M;
  let D;
  let P;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    D = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'tokenDiscovery.ts')).href);
    P = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'priceSeries.ts')).href);
  });

  it('names every filter and view, with its helper and empty line', () => {
    for (const { id, label } of [...D.TOKEN_VIEWS, ...D.TOKEN_FILTERS]) assert.equal(M.en[`tokens.filter.${id}`], label, id);
    for (const { id } of D.TOKEN_FILTERS) {
      assert.equal(M.en[`tokens.helper.${id}`], D.filterHelper(id), id);
      assert.equal(M.en[`tokens.empty.${id}`], D.tokensForFilter(id, []).empty, id);
    }
  });

  it('counts trades the same way', () => {
    assert.equal(M.en['tokens.tradeOne'], P.tradesLabel(1));
    assert.equal(M.t('en', 'tokens.tradeMany', { n: '3' }), P.tradesLabel(3));
  });
});

describe('Task words cover lib/tasks.ts and match lib/taskTime.ts', () => {
  let M;
  let W;
  let T;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    W = await import(pathToFileURL(path.join(I18N, 'taskWords.ts')).href);
    T = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'taskTime.ts')).href);
  });

  it('names every category, level and requirement the server accepts, in the same English', () => {
    const tasks = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'lib', 'tasks.ts'), 'utf8');
    const list = (re) => [...tasks.match(re)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(Object.keys(W.CATEGORY_KEYS).sort(), list(/export const TASK_CATEGORIES = \[([^\]]+)\]/));
    assert.deepEqual(Object.keys(W.LEVEL_KEYS).sort(), list(/export const TASK_LEVELS = \[([^\]]+)\]/));
    assert.deepEqual(Object.keys(W.REQUIREMENT_KEYS).sort(), list(/const REQUIREMENT_KINDS = new Set\(\[([^\]]+)\]\)/));
    const english = (keys) => Object.fromEntries(Object.entries(keys).map(([value, key]) => [value, M.en[key]]));
    assert.deepEqual(english(W.CATEGORY_KEYS), { social: 'Social', onchain: 'On-chain', community: 'Community', content: 'Content' });
    assert.deepEqual(english(W.LEVEL_KEYS), { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' });
    assert.deepEqual(english(W.REQUIREMENT_KEYS), {
      x_post: 'Submit your X post link',
      link: 'Submit a link',
      text: 'Submit a written answer',
    });
  });

  it('has a key for every clock shape, in the same English', () => {
    const now = Date.UTC(2026, 0, 1);
    const at = (ms) => new Date(now + ms).toISOString();
    const shapes = [
      T.formatRemaining(at(-1), now),
      T.formatRemaining(at(3 * 86400000 + 5 * 3600000), now),
      T.formatRemaining(at(2 * 3600000 + 7 * 60000), now),
      T.formatRemaining(at(9 * 60000), now),
      ...['completed', 'cancelled', 'review'].map((s) => T.formatCardEnds(at(1), s, now)),
      T.formatCardEnds(at(-1), 'live', now),
      T.formatCardEnds(at(30 * 60000), 'live', now),
      T.formatCardEnds(at(5 * 3600000), 'live', now),
      T.formatCardEnds(at(5 * 86400000), 'live', now),
    ];
    for (const text of shapes) {
      const hit = W.taskClockText(text);
      assert.ok(hit, `no key for "${text}"`);
      assert.equal(M.t('en', hit.key, hit.vars), text);
      assert.doesNotMatch(M.t('id', hit.key, hit.vars), /\{\w+\}/, text);
    }
    assert.equal(W.taskClockText('something new'), null);
  });
});

describe('Project words match what lib/ and the stored project write', () => {
  const fs = require('fs');
  const WEB = path.join(__dirname, '..', 'web');
  let M;
  let W;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    W = await import(pathToFileURL(path.join(I18N, 'projectWords.ts')).href);
  });

  it('has a key for every activity line lib/tasks.ts writes, in the same English', () => {
    const tasks = fs.readFileSync(path.join(WEB, 'lib', 'tasks.ts'), 'utf8');
    const body = tasks.slice(tasks.indexOf('function activityFrom('), tasks.indexOf('return events', tasks.indexOf('function activityFrom(')));
    const lines = [...body.matchAll(/label: `([^`]+)`/g)].map((m) =>
      m[1].replace(/\$\{row\.ref\}/g, '42').replace(/\$\{row\.title\}/g, 'Post about Flizy')
    );
    assert.equal(lines.length, 4, 'activityFrom no longer writes the four lines this test expects');
    for (const line of lines) {
      assert.doesNotMatch(line, /\$\{/, line);
      const hit = W.projectActivityText(line);
      assert.ok(hit, `no key for "${line}"`);
      assert.equal(M.t('en', hit.key, hit.vars), line);
    }
    assert.equal(W.projectActivityText('Something else happened'), null);
  });

  it('has a key for every image error lib/projectImage.ts throws, in the same English', () => {
    const source = fs.readFileSync(path.join(WEB, 'lib', 'projectImage.ts'), 'utf8');
    const thrown = [...source.matchAll(/throw new Error\('([^']+)'\)/g)].map((m) => m[1]);
    assert.ok(thrown.length >= 4);
    assert.deepEqual(Object.keys(W.IMAGE_ERROR_KEYS).sort(), [...new Set(thrown)].sort());
    for (const [english, key] of Object.entries(W.IMAGE_ERROR_KEYS)) assert.equal(M.en[key], english);
  });

  it('words every saved link label, and leaves the brand names as saved', () => {
    const projects = fs.readFileSync(path.join(WEB, 'components', 'AccountProjects.tsx'), 'utf8');
    const block = projects.match(/export const LINK_LABEL: Record<string, string> = \{([^}]+)\}/)[1];
    const labels = [...block.matchAll(/: '([^']+)'/g)].map((m) => m[1]);
    for (const label of labels) {
      const key = W.STORED_LINK_KEYS[label];
      if (key) assert.equal(M.en[key], label);
      else assert.ok(['X', 'Telegram', 'GitHub'].includes(label), `${label} has no key`);
    }
  });
});

describe('Account country list', () => {
  const fs = require('fs');
  const prefs = fs.readFileSync(path.join(__dirname, '..', 'web', 'components', 'AccountPrefs.tsx'), 'utf8');

  it('names countries in the reader\'s language, and still finds one by its English name', () => {
    assert.match(prefs, /new Intl\.DisplayNames\(\[locale\], \{ type: 'region' \}\)/);
    assert.match(prefs, /if \(locale === 'en'\) return rows;/);
    assert.match(prefs, /country\.english\.toLowerCase\(\)\.includes\(q\)/);
    // The runtime this ships to has Indonesian region names.
    assert.equal(new Intl.DisplayNames(['id'], { type: 'region' }).of('KR'), 'Korea Selatan');
  });
});

describe('Password policy errors match lib/passwordPolicy.ts', () => {
  it('has a key for every error the policy returns, in the same English', async () => {
    const M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    const W = await import(pathToFileURL(path.join(I18N, 'accountWords.ts')).href);
    const source = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'lib', 'passwordPolicy.ts'), 'utf8');
    const errors = [...source.matchAll(/error:\s*'([^']+)'/g)].map((m) => m[1]);
    assert.ok(errors.length >= 5, 'the policy no longer returns the errors this test expects');
    assert.deepEqual(Object.keys(W.PASSWORD_ERROR_KEYS).sort(), [...new Set(errors)].sort());
    for (const [english, key] of Object.entries(W.PASSWORD_ERROR_KEYS)) assert.equal(M.en[key], english);
  });
});

describe('Search places and Google sign-in words match lib/', () => {
  let M;
  let W;
  let S;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    W = await import(pathToFileURL(path.join(I18N, 'chromeWords.ts')).href);
    S = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'searchIndex.ts')).href);
  });

  it('names every search place, in the same English', () => {
    assert.deepEqual(Object.keys(W.PLACE_KEYS).sort(), S.PLACES.map((p) => p.title).sort());
    for (const p of S.PLACES) {
      assert.equal(M.en[W.PLACE_KEYS[p.title].title], p.title, p.title);
      assert.equal(M.en[W.PLACE_KEYS[p.title].subtitle], p.subtitle, p.title);
    }
  });

  it('finds a place by its Indonesian name, and keeps paused places out', () => {
    const id = (key, vars) => M.t('id', key, vars);
    assert.deepEqual(W.matchLocalPlaces('dompet', id).map((r) => r.href), ['/dashboard/wallet']);
    assert.ok(W.matchLocalPlaces('kea', id).some((r) => r.href === '/dashboard/account?s=security'));
    assert.deepEqual(W.matchLocalPlaces('buat tugas', id), []);
    assert.equal(W.localResult(S.POPULAR_PLACES[0], id).title, M.id['place.pay']);
  });

  it('words every Google sign-in error lib/googleLoginCopy.ts has, in the same English', async () => {
    const G = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'googleLoginCopy.ts')).href);
    const source = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'lib', 'googleLoginCopy.ts'), 'utf8');
    const codes = [...source.matchAll(/^\s+([a-z_]+): '/gm)].map((m) => m[1]);
    assert.deepEqual(Object.keys(W.GOOGLE_ERROR_KEYS).sort(), codes.sort());
    for (const code of codes) assert.equal(M.en[W.GOOGLE_ERROR_KEYS[code]], G.googleLoginError(code), code);
  });
});

describe('Tab titles follow the language, link previews stay English', () => {
  const fs = require('fs');
  const APP = path.join(__dirname, '..', 'web', 'app');
  const pages = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return pages(full);
      return /^(page|layout)\.tsx$/.test(e.name) ? [full] : [];
    });
  let M;
  before(async () => {
    M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
  });

  it('gives every fixed English title a tab title with the same English', () => {
    let seen = 0;
    for (const file of pages(APP)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/title: '([^']+)',\s*\n\s*tabTitle: await localTitle\('([\w.]+)'\)/g)) {
        seen += 1;
        assert.equal(M.en[m[2]], m[1], path.relative(APP, file));
      }
    }
    assert.ok(seen >= 13, `found ${seen} titled pages`);
  });

  it('keeps the link-preview title English while the tab title changes', async () => {
    const S = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'seo.ts')).href);
    const meta = S.pageMetadata({ title: 'Log in to Flizy', tabTitle: M.id['title.login'], description: 'x', path: '/login' });
    assert.deepEqual(meta.title, { absolute: M.id['title.login'] });
    assert.equal(meta.openGraph.title, 'Log in to Flizy');
    assert.equal(meta.twitter.title, 'Log in to Flizy');
    assert.deepEqual(S.pageMetadata({ title: 'Log in to Flizy', description: 'x', path: '/login' }).title, { absolute: 'Log in to Flizy' });
  });

  it('shows the English-applies note on Terms and Privacy only in a language that has its own text for it', async () => {
    const L = await import(pathToFileURL(path.join(I18N, 'legalNote.ts')).href);
    const bound = (locale) => ({ locale, t: (key) => M.t(locale, key) });
    assert.deepEqual(L.legalNote(bound('id')), { text: M.id['legal.englishApplies'], lang: 'id' });
    assert.equal(L.legalNote(bound('en')), undefined);
    assert.equal(L.legalNote(bound('ko')), undefined);
    for (const page of ['terms', 'privacy']) {
      const src = fs.readFileSync(path.join(APP, page, 'page.tsx'), 'utf8');
      assert.match(src, /const note = legalNote\(await serverT\(\)\);/);
      assert.match(src, /note=\{note\}/);
    }
  });
});

describe('Copy trade paste errors match lib/copyPaste.ts', () => {
  it('words every error the paste can return', async () => {
    const M = await import(pathToFileURL(path.join(I18N, 'messages.ts')).href);
    const P = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'copyPaste.ts')).href);
    const address = '0x' + '1'.repeat(40);
    const errors = [
      P.splitWalletPaste('', []).error,
      P.splitWalletPaste('x'.repeat(200000), []).error,
      P.splitWalletPaste(Array.from({ length: 101 }, (_, i) => '0x' + String(i).padStart(40, '0')).join('\n'), []).error,
      P.splitWalletPaste('hello there', []).error,
    ].filter(Boolean);
    assert.ok(errors.length >= 3, 'the paste did not return the errors this test expects');
    const words = Object.keys(M.en).filter((k) => k.startsWith('copy.paste.')).map((k) => M.en[k]);
    for (const error of errors) assert.ok(words.includes(error), error);
    assert.equal(P.splitWalletPaste(address, []).error, '');
  });
});

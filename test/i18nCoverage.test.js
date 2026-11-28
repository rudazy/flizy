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
  /** A line of JSX text or a quoted English sentence the screen writes itself. */
  const ENGLISH =
    /^\s+[A-Z][a-z]+(?: [A-Za-z@{}'.]+)+[.!?]?$|>\s*[A-Z][a-z]+ [a-z][^<{]*<|(?:aria-label|title|placeholder|label)="[A-Za-z]|'[A-Z][a-z]+ [a-z]+[^']*\.'/;
  // Brand names and PIN (the same word in Indonesian), the bot command, the bot's own
  // English lines the screens match on, and tab metadata (a link preview reads English).
  const ALLOWED = /FLIZY|SIMPLE\. SOCIAL\. GLOBAL\.|flizy claim|UNLOCK_WINDOW = |UNLINK_LINE = |already on your account|="(PIN|WhatsApp|Telegram|X \(Twitter\))"|pageMetadata\(/;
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

  it('holds the Balances cards to the screen, so a longer subtitle truncates', () => {
    const balances = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'components', 'WalletBalances.tsx'), 'utf8');
    assert.ok(balances.includes('<div className="grid grid-cols-[minmax(0,1fr)] gap-[12.5px]">'));
  });
});

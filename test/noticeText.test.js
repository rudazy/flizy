/**
 * Payment notices in the reader's language (web/lib/noticeText.ts).
 *
 * Covers: every line web/lib/payNotice.ts formatPaymentReceived writes (the
 * received line, a business fee, a note, the wallet link) and the shape
 * lib/api/paymentWatcher.js stores, reworded in Indonesian with the amount,
 * asset, sender, note and link kept as stored; a claim payout's sender
 * label translated; English unchanged; and any body of another shape shown
 * as stored, even one that starts the same way.
 *
 * Run: node --test test/noticeText.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let localizeNotice;
let formatPaymentReceived;
let M;
before(async () => {
  ({ localizeNotice } = await import('../web/lib/noticeText.ts'));
  ({ formatPaymentReceived } = await import('../web/lib/payNotice.ts'));
  M = await import('../web/lib/i18n/messages.ts');
});

const id = (key, vars) => M.t('id', key, vars);
const en = (key, vars) => M.t('en', key, vars);
const URL = 'https://flizy.app/dashboard/wallet';

describe('a stored payment notice', () => {
  it('reads in Indonesian, with every value kept as stored', () => {
    const body = formatPaymentReceived({ amount: '0.01', asset: 'ETH', fromLabel: '@ada_01', note: 'lunch. thanks', walletUrl: URL });
    assert.equal(
      localizeNotice(body, id),
      ['Anda menerima 0.01 ETH dari @ada_01.', 'Untuk: lunch. thanks', '', `Sudah ada di dompet Flizy Anda: ${URL}`].join('\n')
    );
  });

  it('leaves out the business fee line older notices carry, and translates the claim payout sender', () => {
    // Stored before payment notices stopped naming the fee: the bell drops the
    // line in either language. What Flizy kept is in the business's history.
    const body = ['You received 9.95 tUSD from a held claim.', 'Flizy kept 0.05 tUSD as the business fee on 10 tUSD.', '', `It is in your Flizy wallet: ${URL}`].join('\n');
    const inId = localizeNotice(body, id);
    assert.equal(inId.split('\n')[0], 'Anda menerima 9.95 tUSD dari klaim yang ditahan.');
    assert.doesNotMatch(inId, /Flizy menahan|Flizy kept|biaya bisnis/);
    assert.doesNotMatch(localizeNotice(body, en), /Flizy kept|business fee/);
    // A notice written now has no such line to begin with.
    assert.doesNotMatch(formatPaymentReceived({ amount: '9.95', asset: 'TUSD', fromLabel: '@ada', walletUrl: URL }), /Flizy kept/);
  });

  it('reads the shape the bots store the same way', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'api', 'paymentWatcher.js'), 'utf8');
    assert.match(src, /\[`You received \$\{amount\} \$\{label\} from \$\{fromLabel\}\.`, '', `It is in your Flizy wallet: \$\{config\.siteUrl\}\/dashboard\/wallet`\]\.join\('\\n'\)/);
    const body = ['You received 5 tUSD from Acme Store.', '', `It is in your Flizy wallet: ${URL}`].join('\n');
    assert.equal(localizeNotice(body, id), ['Anda menerima 5 tUSD dari Acme Store.', '', `Sudah ada di dompet Flizy Anda: ${URL}`].join('\n'));
  });

  it('is unchanged in English', () => {
    const body = formatPaymentReceived({ amount: '0.01', asset: 'ETH', fromLabel: '@ada', note: 'rent', walletUrl: URL });
    assert.equal(localizeNotice(body, en), body);
  });

  it('shows any other body as stored', () => {
    for (const body of [
      'Something else entirely.',
      'You received a lot.',
      ['You received 1 ETH from @ada.', 'A line this does not know.'].join('\n'),
    ]) {
      assert.equal(localizeNotice(body, id), body, body);
    }
  });

  it('the bell shows notices through it', () => {
    const bell = fs.readFileSync(path.join(__dirname, '..', 'web', 'components', 'NoticeBell.tsx'), 'utf8');
    assert.match(bell, /\{localizeNotice\(row\.body, t\)\}/);
  });
});

/**
 * Merchant Mode slice 2: the receive screen (/dashboard/business), the share
 * button on the pay QR (components/PayIdentity.tsx), and a business's name and
 * logo on its pay page (web/lib/businessProfile.ts publicBusiness).
 *
 * Pinned: a pay page shows a business only when the account is open, has
 * Business on and a business name, and never its contact or verification
 * status; the @username stays under the business name; the QR still encodes
 * the pay-code link and never a wallet address; Share uses the phone's share
 * sheet and falls back to copying the message; the business flag leaves the
 * server only when selected; and Home's Receive goes to the receive screen
 * for a business.
 *
 * Run: node --test test/merchantReceive.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

let BP;
let PA;
before(async () => {
  BP = await import('../web/lib/businessProfile.ts');
  PA = await import('../web/lib/publicAccount.ts');
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const LOGO = 'a'.repeat(32) + '.png';

function db(row) {
  return createFakeSupabase({
    accounts: [
      {
        id: 'acc-shop',
        is_business: true,
        business_name: 'Ada Kitchen',
        business_category: 'food',
        business_logo_path: LOGO,
        business_contact: '+2348000000000',
        business_verification_status: 'unverified',
        deleted_at: null,
        deactivated_at: null,
        ...row,
      },
    ],
  }).client;
}

describe('a business on its pay page', () => {
  it('shows the name, category and logo, and nothing else', async () => {
    const b = await BP.publicBusiness(db(), 'acc-shop');
    assert.deepEqual(b, { name: 'Ada Kitchen', category: 'food', logoUrl: `/api/business/logo/${LOGO}` });
    assert.doesNotMatch(JSON.stringify(b), /2348|unverified|verified/);
  });

  it('is nothing for an account that is not a business, has no name, or is closed', async () => {
    assert.equal(await BP.publicBusiness(db({ is_business: false }), 'acc-shop'), null);
    assert.equal(await BP.publicBusiness(db({ business_name: null }), 'acc-shop'), null);
    assert.equal(await BP.publicBusiness(db({ deleted_at: new Date().toISOString() }), 'acc-shop'), null);
    assert.equal(await BP.publicBusiness(db({ deactivated_at: new Date().toISOString() }), 'acc-shop'), null);
    assert.equal(await BP.publicBusiness(db(), 'acc-unknown'), null);
  });

  it('keeps the @username under the business name, and falls back to the account when the read fails', () => {
    const landing = read('web/components/PayLanding.tsx');
    assert.match(landing, /\{business\?\.name \|\| displayName \|\| handle\}/);
    assert.match(landing, /\{\(business \|\| displayName\) && username \? \(/);
    for (const page of ['web/app/pay/[code]/page.tsx', 'web/app/pay/c/[code]/page.tsx']) {
      const src = read(page);
      assert.match(src, /const business = await publicBusiness\(getSupabase\(\), found\.accountId\)\.catch\(\(\) => null\);/, page);
      assert.match(src, /business=\{business\}/, page);
    }
  });
});

describe('the receive screen', () => {
  const hub = read('web/app/dashboard/business/page.tsx');
  const identity = read('web/components/PayIdentity.tsx');

  it('shows the pay QR, number, username and link, named for the business', () => {
    assert.match(hub, /<PayIdentity url=\{pay\.url\} qrUrl=\{pay\.qrUrl\} code=\{pay\.code\} username=\{pay\.username\} shareName=\{profile\?\.name \|\| null\} \/>/);
    // The QR is the pay-code link, never a wallet address.
    assert.match(identity, /await QR\.toCanvas\(canvas, qrUrl, \{/);
    assert.doesNotMatch(hub, /agent_wallet_address/);
  });

  it('sends a business that turned Business off to Account > Business', () => {
    assert.match(hub, /\{!isBusiness \? \([\s\S]*?href="\/dashboard\/account\?s=business"/);
  });

  it('shares through the phone\'s share sheet, and copies the message where there is none', () => {
    assert.match(identity, /if \(typeof nav\.share === 'function'\) \{\s*try \{\s*await nav\.share\(\{ text \}\);\s*return;/);
    assert.match(identity, /if \(err instanceof Error && err\.name === 'AbortError'\) return;/);
    assert.match(identity, /await navigator\.clipboard\.writeText\(text\);/);
    assert.match(read('web/lib/i18n/payer.ts'), /'payMe\.shareText': 'Pay \{name\} on Flizy: \{link\}',/);
  });

  it('is where Home\'s Receive goes for a business, and Account > Business links to it', () => {
    assert.match(read('web/app/dashboard/page.tsx'), /<ActionRow href=\{data\.account\.is_business \? '\/dashboard\/business' : '\/dashboard\/wallet\?s=fund'\}/);
    assert.match(read('web/components/BusinessAccountPanel.tsx'), /<a href="\/dashboard\/business" className="btn btn-primary w-full no-underline">/);
  });
});

describe('the business flag', () => {
  it('leaves the server only when the caller selected it', () => {
    assert.equal(PA.toPublicAccount({ username: 'ada' }).is_business, undefined);
    assert.equal(PA.toPublicAccount({ is_business: true }).is_business, true);
    assert.equal(PA.toPublicAccount({ is_business: null }).is_business, false);
    assert.match(read('web/app/api/dashboard/route.ts'), /const ACCOUNT_COLS = `\$\{ACCOUNT_COLS_DIAL\}, default_country_iso, is_business`;/);
  });
});

/**
 * Account PIN, Limits and Security slides: what each asks for, and what they
 * do not offer.
 *
 * Run: node --test test/accountSecurity.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', 'web');
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');
const SEC = read('components/AccountSecurity.tsx');
const PAGE = read('app/dashboard/account/page.tsx');
const PROVIDER = read('components/DashboardProvider.tsx');
// The words live in the catalog; the screens show them by key.
const WORDS = read('lib/i18n/accountTabs.ts');

describe('PIN', () => {
  it('checks the PIN and the confirmation before asking for the password', () => {
    assert.match(SEC, /const PIN = \/\^\\d\{4,12\}\$\/;/);
    assert.match(SEC, /if \(again !== pin\) return t\('acct\.pin\.errMatch'\);/);
    assert.match(WORDS, /'acct\.pin\.errMatch': 'The two PINs do not match\.',/);
    assert.match(SEC, /const why = check\(\);\s*setProblem\(why\);\s*if \(!why\) \{\s*setRefused\(false\);\s*setAsking\(true\);/);
  });

  it('the account password is asked for in the sheet, not on the form', () => {
    assert.match(SEC, /\{asking \? \(\s*<PasswordSheet/);
    const form = SEC.slice(SEC.indexOf('export function PinPanel'), SEC.indexOf('{asking ? ('));
    assert.doesNotMatch(form, /SecretInput/);
    assert.match(PAGE, /<PinPanel hasPin=\{Boolean\(data\.account\.has_pin\)\} onSave=\{onPin\}/);
  });

  it('only digits reach the PIN fields', () => {
    assert.match(SEC, /onChange=\{\(e\) => onChange\(e\.target\.value\.replace\(\/\\D\/g, ''\)\)\}/);
  });
});

describe('Limits', () => {
  it('refuses a bad number before asking for the password', () => {
    assert.match(SEC, /if \(raw !== '' && \(!\/\^\(\\d\+\(\\\.\\d\*\)\?\|\\\.\\d\+\)\$\/\.test\(raw\) \|\| !Number\.isFinite\(limit\)\)\) \{/);
    assert.match(SEC, /setProblem\(''\);\s*setRefused\(false\);\s*setPending\(limit\);/);
  });

  it('the account password is asked for in the sheet, then the limit is saved with it', () => {
    assert.match(SEC, /\{pending !== undefined \? \(\s*<PasswordSheet/);
    assert.match(SEC, /const ok = await onSave\(pending, password\);/);
    const form = SEC.slice(SEC.indexOf('export function LimitsPanel'), SEC.indexOf('{pending !== undefined ? ('));
    assert.doesNotMatch(form, /SecretInput/);
    assert.match(PAGE, /<LimitsPanel current=\{currentLimit\} onSave=\{setDailyLimit\} busy=\{busy === 'limit'\} lastError=\{msg\} \/>/);
  });
});

describe('Security', () => {
  it('offers no control for two-step verification, and lists sessions', () => {
    // Two-step verification does not exist yet. Active sessions does.
    assert.equal((SEC.match(/t\('acct\.sec\.notYet'\)/g) || []).length, 1);
    assert.match(SEC, /title=\{t\('acct\.sec\.twoStep'\)\}/);
    assert.match(WORDS, /'acct\.sec\.notYet': 'Not available yet',/);
    assert.match(WORDS, /'acct\.sec\.twoStep': 'Two-step verification',/);
    assert.equal((SEC.match(/<Fold[\s>]/g) || []).length, 5);
    const wallet = read('components/SecureWalletPanel.tsx');
    assert.match(wallet, /<details className="group\/wallet/);
    assert.match(wallet, /<details className="group\/step/);
    assert.match(wallet, /t\('acct\.wallet\.title'\)/);
    assert.match(wallet, /t\('acct\.wallet\.step1'\)/);
    assert.match(WORDS, /'acct\.wallet\.title': 'Secure your wallet',/);
    assert.match(WORDS, /'acct\.wallet\.step1': 'Passkey on your wallet',/);
    assert.match(SEC, /'acct\.sess\.disconnect'/);
    assert.match(WORDS, /'acct\.sess\.disconnect': 'Disconnect all other sessions',/);
    assert.match(SEC, /fetch\('\/api\/account\/sessions', \{ cache: 'no-store' \}\)/);
    assert.match(SEC, /fetch\('\/api\/account\/sessions', \{ method: 'POST' \}\)/);
    assert.match(SEC, /t\('acct\.sess\.onlyHere'\)/);
    assert.match(SEC, /t\('acct\.sess\.signedOutOthers'\)/);
    assert.match(WORDS, /'acct\.sess\.onlyHere': 'This is the only signed-in device\.',/);
    assert.match(WORDS, /'acct\.sess\.signedOutOthers': 'Other devices were signed out\.',/);
  });

  it('Change on the password row opens the change sheet', () => {
    assert.match(SEC, /onClick=\{\(\) => setChanging\(true\)\}\s*aria-haspopup="dialog"/);
    assert.match(SEC, /\{changing \? \(\s*<ChangePasswordSheet/);
    // Checked against the signup rules, matched, and different, before it is sent.
    assert.match(SEC, /const rule = validatePassword\(next\);\s*if \(!rule\.ok\) return setError\(localPasswordError\(rule\.error, t\)\);\s*if \(again !== next\)/);
    assert.match(PAGE, /fetch\('\/api\/account\/password', \{\s*method: 'POST'/);
  });

  it('keeps the legal links and sign out', () => {
    for (const href of ['/docs', '/terms', '/privacy']) assert.ok(SEC.includes(`href="${href}"`), href);
    assert.match(PAGE, /onSignOut=\{\(\) => void onSignOut\(\)\}/);
  });
});

describe('POST /api/account/sessions', () => {
  const SRC = read('app/api/account/sessions/route.ts');

  it('signs the other devices out and does not return the session secret', () => {
    assert.match(SRC, /rejectIfCrossOrigin\(req\)/);
    assert.doesNotMatch(SRC, /requirePassword/);
    assert.match(SRC, /\.neq\('token_hash', hash\)/);
    assert.match(SRC, /\.gt\('expires_at', now\)/);
    assert.match(SRC, /sessions: presentSessions\(rows, \(await getSessionKey\(\)\) \|\| ''\)/);
    assert.doesNotMatch(SRC, /NextResponse\.json\(\{[^}]*token_hash/);
  });
});

describe('DELETE /api/account/sessions', () => {
  const SRC = read('app/api/account/sessions/route.ts');
  const HANDLER = SRC.slice(SRC.indexOf('export async function DELETE'));

  it('checks origin, then the session, then the id, before deleting anything', () => {
    const order = ['rejectIfCrossOrigin(req)', 'getAccountIdFromCookie()', 'SESSION_ID.test(id)', '.delete()'];
    let at = -1;
    for (const step of order) {
      const i = HANDLER.indexOf(step);
      assert.ok(i > at, `${step} out of order`);
      at = i;
    }
  });

  it('deletes one row of this account, never this browser', () => {
    assert.match(HANDLER, /\.eq\('id', id\)\s*\.eq\('account_id', accountId\)\s*\.neq\('token_hash', hash\)/);
    assert.match(HANDLER, /if \(!accountId \|\| !hash\)/);
    assert.match(HANDLER, /status: 404/);
  });
});

describe('Active sessions list', () => {
  it('signs out one device by id and keeps the list honest', () => {
    assert.match(SEC, /method: 'DELETE'/);
    assert.match(SEC, /body: JSON\.stringify\(\{ id \}\)/);
    assert.match(SEC, /row\.current \? null : \(/);
    assert.match(SEC, /t\('acct\.sess\.network', \{ place: row\.networkPlace \}\)/);
    assert.match(WORDS, /'acct\.sess\.network': 'Network shows \{place\}',/);
  });

  it('asks for the phone model and remembers the time zone at sign-in', () => {
    assert.match(read('next.config.mjs'), /key: 'Accept-CH', value: 'Sec-CH-UA-Model'/);
    for (const form of ['app/login/LoginForm.tsx', 'app/signup/SignupForm.tsx']) {
      assert.match(read(form), /rememberTimeZone\(\);/, form);
    }
    assert.match(read('lib/cookies.ts'), /sessionClientFrom\(await headers\(\), timeZone\)/);
  });
});

describe('POST /api/account/password', () => {
  const ROUTE_SRC = read('app/api/account/password/route.ts');

  it('same-origin and signed-in only, and the current password goes through the lockout gate', () => {
    const order = ['rejectIfCrossOrigin(req)', 'getAccountIdFromCookie()', 'validatePassword(next)', "requirePassword(supabase, accountId, current, 'change your password')", 'hashPassword(next)'];
    let at = -1;
    for (const step of order) {
      const i = ROUTE_SRC.indexOf(step);
      assert.ok(i > at, `${step} out of order`);
      at = i;
    }
  });

  it('caps the current password before any hashing', () => {
    assert.ok(ROUTE_SRC.indexOf('current.length > 256') < ROUTE_SRC.indexOf('requirePassword('));
  });

  it('refuses keeping the same password', () => {
    assert.match(ROUTE_SRC, /if \(next === current\) \{/);
  });

  it('signs out every other session and renews this one, and says so honestly', () => {
    assert.match(ROUTE_SRC, /await revokeAllSessions\(accountId\);/);
    assert.match(ROUTE_SRC, /if \(signedOutElsewhere\) \{\s*try \{\s*await createSession\(accountId\);/);
    assert.match(ROUTE_SRC, /NextResponse\.json\(\{ ok: true, signedOutElsewhere, stillSignedIn, chatsLocked \}\)/);
  });

  it('locks every linked chat and emails the owner the list of chats', () => {
    assert.match(ROUTE_SRC, /await lockAllChats\(supabase, accountId\);/);
    assert.match(ROUTE_SRC, /chats = await listLinkedChats\(supabase, accountId\);/);
    assert.match(ROUTE_SRC, /passwordChangedMail\(siteOrigin\(\), chats, new Date\(\), chatsLocked\)/);
  });
});

describe('Saving is quick', () => {
  it('PIN, limit and trusted wallets refresh only the account row', () => {
    for (const name of ['setUnlockPin', 'setDailyLimit', 'addTrusted', 'removeTrusted']) {
      const start = PROVIDER.indexOf(`const ${name} = useCallback(`);
      const block = PROVIDER.slice(start, PROVIDER.indexOf('\n  );\n', start));
      assert.match(block, /await loadAccount\(\);/, name);
      assert.doesNotMatch(block, /await load\(\);/, name);
    }
  });
});

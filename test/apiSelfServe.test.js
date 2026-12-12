/**
 * Flizy Pay API platforms an account creates for itself: who may create one,
 * what it starts with, that its keys may carry payout, and that the owner sets
 * its own payout limits. Flizy's switches (pausing a platform, the global
 * payout switch) are unchanged and covered in test/apiFoundation.test.js.
 *
 * Run: node --test test/apiSelfServe.test.js
 */

const { describe, it, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const load = (rel) => import(pathToFileURL(path.join(WEB, rel)).href);

const WALLET = '0x' + 'ab'.repeat(20);

describe('who may create a platform', () => {
  let E;
  before(async () => {
    E = await load('lib/apiEligibility.ts');
  });

  it('needs only the Flizy wallet: no email, verified or not', async () => {
    const fake = createFakeSupabase({
      accounts: [
        { id: 'a-chat-only', email: null, email_verified_at: null, agent_wallet_address: WALLET },
        { id: 'a-nowallet', email_verified_at: '2026-11-01T00:00:00Z', agent_wallet_address: null },
        { id: 'a-ok', email_verified_at: '2026-11-01T00:00:00Z', agent_wallet_address: WALLET.toUpperCase().replace('0X', '0x') },
      ],
    });
    assert.deepEqual(await E.platformEligibility(fake.client, 'a-chat-only'), { ok: true, wallet: WALLET });
    assert.deepEqual(await E.platformEligibility(fake.client, 'a-nowallet'), {
      ok: false,
      needs: 'wallet',
      message: 'Your Flizy wallet is not ready yet. Try again in a minute.',
    });
    assert.deepEqual(await E.platformEligibility(fake.client, 'a-ok'), { ok: true, wallet: WALLET });
    assert.equal((await E.platformEligibility(fake.client, 'missing')).needs, 'wallet');
  });
});

describe('creating a platform', () => {
  let P;
  let fake;
  before(async () => {
    P = await load('lib/apiPlatforms.ts');
  });
  beforeEach(() => {
    fake = createFakeSupabase({ api_platforms: [], api_keys: [], api_key_events: [], api_platform_limits: [] });
  });

  it('starts enabled, on the standard payout fee, bound to the wallet, recording the terms', async () => {
    const made = await P.createPlatform(fake.client, { id: 'acc-1', wallet: WALLET }, { name: '  Acme\nPay  ', acceptTerms: true });
    const row = fake.db.tables.api_platforms[0];
    assert.equal(row.account_id, 'acc-1');
    assert.equal(row.display_name, 'Acme Pay');
    assert.equal(row.wallet_address, WALLET);
    assert.equal(row.enabled, true);
    assert.equal(row.payout_fee_mode, 'tier');
    assert.equal(row.fee_bps, 0);
    assert.equal(row.created_by, 'owner');
    assert.equal(row.terms_version, P.API_TERMS_VERSION);
    assert.ok(Number.isFinite(Date.parse(row.terms_accepted_at)));
    assert.equal(made.display_name, 'Acme Pay');
  });

  it('refuses without a name, without the terms, or without a wallet', async () => {
    await assert.rejects(P.createPlatform(fake.client, { id: 'acc-1', wallet: WALLET }, { name: '   ', acceptTerms: true }), /name/);
    await assert.rejects(P.createPlatform(fake.client, { id: 'acc-1', wallet: WALLET }, { name: 'Acme', acceptTerms: false }), /Terms of service/);
    await assert.rejects(P.createPlatform(fake.client, { id: 'acc-1', wallet: 'nope' }, { name: 'Acme', acceptTerms: true }), /wallet/);
    assert.equal(fake.db.tables.api_platforms.length, 0);
  });

  it('allows one platform per account', async () => {
    const taken = {
      from: () => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }) }) }),
        // The existing platform is not a Merchant Mode one, so nothing is upgraded.
        update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }),
      }),
    };
    await assert.rejects(
      P.createPlatform(taken, { id: 'acc-1', wallet: WALLET }, { name: 'Acme', acceptTerms: true }),
      (err) => err instanceof P.KeyRequestError && /already has a platform/.test(err.message)
    );
  });

  it('accepts the Terms of service version on /terms', () => {
    const updated = read('web/app/terms/page.tsx').match(/const UPDATED = '(\d{1,2}) (\w+) (\d{4})';/);
    assert.ok(updated, 'the Terms of service date was not found');
    const month = String(new Date(`${updated[2]} 1, 2000`).getMonth() + 1).padStart(2, '0');
    assert.equal(P.API_TERMS_VERSION, `terms-${updated[3]}-${month}-${updated[1].padStart(2, '0')}`);
  });
});

describe('keys and limits the owner sets', () => {
  let P;
  let K;
  let fake;
  const platform = { id: 'plat-1', account_id: 'acc-1', display_name: 'Acme', wallet_address: WALLET, enabled: true, fee_bps: 0 };
  before(async () => {
    P = await load('lib/apiPlatforms.ts');
    K = await load('lib/apiKeys.ts');
  });
  beforeEach(() => {
    fake = createFakeSupabase({ api_platforms: [platform], api_keys: [], api_key_events: [], api_platform_limits: [] });
  });

  it('gives a key any permission, payout included', async () => {
    assert.deepEqual(K.cleanScopes(['payout', 'read']), ['read', 'payout']);
    const made = await P.createKey(fake.client, platform, { label: 'Server', scopes: ['payout'], ipAllowlist: [], mode: 'test' });
    assert.deepEqual(made.key.scopes, ['payout']);
  });

  it('reads amounts in the asset decimals and refuses anything else', () => {
    assert.equal(P.limitUnits('TUSD', '50'), 50_000_000n);
    assert.equal(P.limitUnits('TUSD', '0.000001'), 1n);
    assert.equal(P.limitUnits('ETH', '0.5'), 500_000_000_000_000_000n);
    for (const bad of ['0', '-1', '1e3', 'abc', '', '0.0000001', null]) assert.equal(P.limitUnits('TUSD', bad), null, String(bad));
  });

  it('sets, replaces and removes one asset, and never lets one payout exceed the day', async () => {
    await P.setLimit(fake.client, platform, { symbol: 'TUSD', maxPayout: 10n, dailyMax: 100n });
    await P.setLimit(fake.client, platform, { symbol: 'TUSD', maxPayout: 20n, dailyMax: 200n });
    assert.deepEqual(
      fake.db.tables.api_platform_limits.map((r) => [r.platform_id, r.symbol, r.max_payout, r.daily_max]),
      [['plat-1', 'TUSD', '20', '200']]
    );
    await assert.rejects(P.setLimit(fake.client, platform, { symbol: 'ETH', maxPayout: 5n, dailyMax: 4n }), /per day/);
    await P.removeLimit(fake.client, platform, 'TUSD');
    assert.equal(fake.db.tables.api_platform_limits.length, 0);
  });
});

describe('key notices reach the owner without an email', () => {
  let N;
  before(async () => {
    N = await load('lib/ownerNotice.ts');
  });
  const body = { subject: 'New Flizy API key', text: 'A new API key was created.' };
  const senders = (log, { mail = true, chat = 1 } = {}) => ({
    mail: async (id) => {
      log.push(['mail', id]);
      if (mail instanceof Error) throw mail;
      return mail;
    },
    chat: async (id, text) => {
      log.push(['chat', id, text]);
      if (chat instanceof Error) throw chat;
      return chat;
    },
  });
  const db = createFakeSupabase({
    accounts: [
      { id: 'verified', email: 'a@example.com', email_verified_at: '2026-11-01T00:00:00Z' },
      { id: 'unverified', email: 'b@example.com', email_verified_at: null },
      { id: 'chat-only', email: null, email_verified_at: null },
    ],
  }).client;

  it('mails a verified email, and never mails an unverified one', async () => {
    const log = [];
    assert.equal(await N.warnOwner(db, 'verified', body, senders(log)), true);
    assert.equal(await N.warnOwner(db, 'unverified', body, senders(log)), true);
    assert.deepEqual(log, [
      ['mail', 'verified'],
      ['chat', 'unverified', 'New Flizy API key\n\nA new API key was created.'],
    ]);
  });

  it('counts an owner with no way to be reached as done, and retries a failed send', async () => {
    assert.equal(await N.warnOwner(db, 'chat-only', body, senders([], { chat: 0 })), true);
    assert.equal(await N.warnOwner(db, 'chat-only', body, senders([], { chat: new Error('down') })), false);
    assert.equal(await N.warnOwner(db, 'verified', body, senders([], { mail: false })), false);
    assert.equal(await N.warnOwner(db, 'verified', body, senders([], { mail: new Error('down') })), false);
  });

  it('is what every key route and the notice runner send with', () => {
    for (const route of [
      'web/app/api/developers/keys/route.ts',
      'web/app/api/developers/keys/[id]/revoke/route.ts',
      'web/app/api/developers/keys/[id]/rotate/route.ts',
      'web/app/api/internal/api-key-notices/route.ts',
    ]) {
      const src = read(route);
      assert.match(src, /mailKeyEvents\(db, keyNoticeSender\(db\),/, route);
      assert.doesNotMatch(src, /mailOwner/, route);
    }
  });
});

describe('an API platform owner may add a passkey, and nothing more of the custody steps', () => {
  let C;
  before(async () => {
    process.env.CUSTODY_PILOT_ACCOUNTS = 'pilot-1';
    C = await load('lib/custody/ceremony.ts');
  });

  it('is full for the pilot, passkey for a platform owner, none for everyone else', async () => {
    const db = createFakeSupabase({ api_platforms: [{ id: 'p1', account_id: 'owner-1' }] }).client;
    assert.equal(await C.custodyAccess(db, 'pilot-1'), 'full');
    assert.equal(await C.custodyAccess(db, 'owner-1'), 'passkey');
    assert.equal(await C.custodyAccess(db, 'someone'), 'none');
    assert.equal(await C.custodyAccess(db, ''), 'none');
  });

  it('opens the passkey step to it, and keeps the chat-payment permissions with the pilot', async () => {
    const src = read('web/lib/custody/ceremony.ts');
    const body = (name) => src.slice(src.indexOf(`export async function ${name}(`), src.indexOf('\n}\n', src.indexOf(`export async function ${name}(`)));
    for (const fn of ['beginPasskey', 'finishPasskey']) assert.match(body(fn), /await assertPasskeyAllowed\(supabase, accountId\);/, fn);
    for (const fn of ['beginDelegations', 'finishDelegations']) assert.match(body(fn), /assertPilot\(accountId\);/, fn);
    assert.match(read('web/lib/custody/approvals.ts'), /if \(!inPilot\(accountId\)\) throw new ClientError\(NOT_IN_PILOT\);/);
    assert.match(read('web/app/api/custody/delegations/route.ts'), /if \(!inPilot\(accountId\)\) return NextResponse\.json\(\{ error: NOT_IN_PILOT \}, \{ status: 403 \}\);/);
    assert.match(read('web/app/api/custody/passkey/route.ts'), /if \(\(await custodyAccess\(supabase, accountId\)\) === 'none'\) return/);
  });

  it('shows such an owner the passkey step only, and no delegations', async () => {
    const src = read('web/lib/custody/ceremony.ts');
    assert.match(src, /delegations: \(access === 'full' \? live \?\? \[\] : \[\]\)/);
    assert.match(src, /pilot: access === 'full',\s*access,/);
    const panel = read('web/components/SecureWalletPanel.tsx');
    assert.match(panel, /if \(!status\?\.access\) return null;\s*const full = status\.access === 'full';/);
    assert.match(panel, /\{full \? \(\s*<>\s*<Step n=\{2\}/);
  });
});

describe('a self-created platform never reads as reviewed by Flizy', () => {
  it('names it as an API platform to the people it pays, and keeps "Flizy partner" for one Flizy approved', () => {
    const worker = read('lib/api/payoutWorker.js');
    assert.match(worker, /return createdBy === 'owner' \? `\$\{name\} \(via Flizy API\)` : `\$\{name\} \(Flizy partner\)`;/);
    assert.match(worker, /formatPartnerNotice\(\{ platformName: platform\.display_name, createdBy: platform\.created_by,/);
    assert.match(worker, /formatPartnerClaimNotice\(\{ platformName: platform\.display_name, createdBy: platform\.created_by,/);
    assert.match(worker, /fromLabel: partnerLabel\(platform\.display_name, platform\.created_by\)/);
    assert.match(worker, /\.select\('id, account_id, display_name, wallet_address, enabled, claim_expiry_default_days, claim_expiry_max_days, fee_bps, payout_fee_mode, created_by'\)/);
  });

  it('tells a payer on the checkout that Flizy has not reviewed the business, and who set it up', async () => {
    const checkout = read('web/lib/checkout.ts');
    assert.match(checkout, /platformReviewed: platform\.created_by !== 'owner',/);
    const page = read('web/app/checkout/[id]/page.tsx');
    assert.match(page, /\{view\.platformReviewed \? null : \(/);
    assert.match(page, /t\('checkout\.unreviewed', \{ owner: `@\$\{view\.platformOwner\}` \}\) : t\('checkout\.unreviewedAnon'\)/);
    assert.doesNotMatch(checkout + read('lib/api/checkoutPay.js'), /A Flizy partner/);
    const M = await import(pathToFileURL(path.join(WEB, 'lib', 'i18n', 'messages.ts')).href);
    assert.match(M.t('en', 'checkout.unreviewed', { owner: '@shop' }), /^Set up by @shop on Flizy\. Flizy has not reviewed this business/);
    assert.match(M.t('id', 'checkout.unreviewed', { owner: '@shop' }), /^Dibuat oleh @shop di Flizy\./);
  });
});

describe('the routes and the Developers tab', () => {
  it('create a platform and set limits only with the account password, from this site', () => {
    for (const route of ['web/app/api/developers/platform/route.ts', 'web/app/api/developers/limits/route.ts']) {
      const src = read(route);
      assert.match(src, /const denied = rejectIfCrossOrigin\(req\);/, route);
      assert.match(src, /await requirePassword\(db, accountId, String\(body\.password \|\| ''\),/, route);
    }
    assert.match(read('web/app/api/developers/platform/route.ts'), /const eligible = await platformEligibility\(db, accountId\);\s*if \(!eligible\.ok\)/);
    assert.match(read('web/app/api/developers/limits/route.ts'), /if \(!platform\.enabled\) return/);
  });

  it('shows Developers to every signed-in account, with the create card when there is no platform', () => {
    const page = read('web/app/dashboard/account/page.tsx');
    assert.match(page, /\{ id: 'developers', label: t\('acct\.tab\.developers'\) \},/);
    assert.match(page, /\{slide === 'developers' \? <AccountDevelopers \/> : null\}/);
    assert.doesNotMatch(page, /isPlatform/);
    const dev = read('web/components/AccountDevelopers.tsx');
    assert.match(dev, /fetch\('\/api\/developers', \{ cache: 'no-store' \}\)/);
    assert.match(dev, /post\('\/api\/developers\/platform', \{ name: platformName, acceptTerms, password \}\)/);
    assert.match(read('web/app/api/developers/route.ts'), /code: 'no_platform',\s*canCreate: eligible\.ok,/);
  });

  it('holds the create card and the platform details to the card width, so nothing runs past it at 360px', () => {
    const dev = read('web/components/AccountDevelopers.tsx');
    assert.ok(dev.includes('<div className="grid grid-cols-[minmax(0,1fr)] gap-3 px-5 pb-5">'));
    assert.ok(dev.includes('<dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-2 px-5 pb-5 font-sans text-[13.5px]">'));
  });
});

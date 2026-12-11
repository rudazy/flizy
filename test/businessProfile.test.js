/**
 * Merchant Mode slice 1: the business profile (web/lib/businessProfile.ts,
 * /api/account/business PATCH, /api/account/business/logo,
 * /api/business/logo/[file], the profile card on Account > Business).
 *
 * Pinned: a save is checked at the door (lengths as the database checks them,
 * categories from the list, no control or bidi characters) and never writes
 * the verification status; a logo is WebP, JPEG or PNG only (never SVG), at
 * most 512 KB, stored under a random name, for a business only, with the old
 * file removed and a failed write cleaning up after itself; a logo is served
 * only while it is the current logo of an open business; profile writes are
 * capped per account; the routes check the session and the site's origin; and
 * nothing calls a business verified.
 *
 * Run: node --test test/businessProfile.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

let BP;
let CL;
before(async () => {
  BP = await import('../web/lib/businessProfile.ts');
  CL = await import('../web/lib/callerLimit.ts');
});

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ME = 'acc-me';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

/** The fake database plus a bucket that records what it holds. */
function world(account = {}) {
  const fake = createFakeSupabase({ accounts: [{ id: ME, is_business: true, business_logo_path: null, deleted_at: null, deactivated_at: null, ...account }] });
  const files = new Map();
  const failUpdate = { on: false };
  const client = {
    from: (t) => {
      const q = fake.client.from(t);
      if (failUpdate.on && t === 'accounts') {
        const realUpdate = q.update.bind(q);
        q.update = (patch) => {
          realUpdate(patch);
          return { eq: async () => ({ error: { message: 'write failed' } }) };
        };
      }
      return q;
    },
    storage: {
      from: () => ({
        upload: async (p, body) => {
          files.set(p, body);
          return { error: null };
        },
        download: async (p) => (files.has(p) ? { data: files.get(p), error: null } : { data: null, error: { message: 'missing' } }),
        remove: async (paths) => {
          for (const p of paths) files.delete(p);
          return { error: null };
        },
      }),
    },
  };
  return { fake, files, client, failUpdate, row: () => fake.db.tables.accounts[0] };
}

describe('saving a profile', () => {
  it('trims and stores what was sent, clears what is empty, and leaves the rest', () => {
    const r = BP.profilePatch({ name: '  Ada   Kitchen ', category: 'food', description: '', contact: 'wa: 0801' });
    assert.deepEqual(r, { ok: true, patch: { business_name: 'Ada Kitchen', business_description: null, business_contact: 'wa: 0801', business_category: 'food' } });
    assert.deepEqual(BP.profilePatch({ name: 'Ada' }), { ok: true, patch: { business_name: 'Ada' } });
  });

  it('refuses lengths the database would refuse, an unknown category, and control characters', () => {
    assert.equal(BP.profilePatch({ name: 'A' }).problem, 'name');
    assert.equal(BP.profilePatch({ name: 'A'.repeat(51) }).problem, 'name');
    assert.equal(BP.profilePatch({ description: 'x'.repeat(161) }).problem, 'description');
    assert.equal(BP.profilePatch({ contact: 'x'.repeat(81) }).problem, 'contact');
    assert.equal(BP.profilePatch({ category: 'casino' }).problem, 'category');
    assert.equal(BP.profilePatch({ name: 'Ada‮Kitchen' }).problem, 'characters', 'a bidi control');
    assert.equal(BP.profilePatch({ description: 'line\nbreak' }).problem, 'characters');
  });

  it('never writes the verification status, whatever is sent', () => {
    const r = BP.profilePatch({ name: 'Ada', verification: 'verified', business_verification_status: 'verified', is_business: false });
    assert.deepEqual(Object.keys(r.patch), ['business_name']);
  });

  it('reads a row back as the card shows it', () => {
    assert.deepEqual(
      BP.profileOf({ business_name: 'Ada', business_category: 'casino', business_logo_path: '../x.png', business_verification_status: 'whatever', default_country_iso: 'NG' }),
      { name: 'Ada', category: null, description: null, contact: null, country: 'NG', logoUrl: null, verification: 'unverified' }
    );
    assert.equal(BP.profileOf({ business_logo_path: 'a'.repeat(32) + '.png' }).logoUrl, `/api/business/logo/${'a'.repeat(32)}.png`);
  });
});

describe('the logo', () => {
  const rid = () => 'b'.repeat(32);

  it('stores a PNG under a random name and drops the old file', async () => {
    const w = world({ business_logo_path: 'c'.repeat(32) + '.png' });
    w.files.set('c'.repeat(32) + '.png', PNG);
    const r = await BP.uploadLogo({ supabase: w.client, randomId: rid }, ME, PNG);
    assert.equal(r.status, 200);
    assert.equal(r.body.logoUrl, `/api/business/logo/${'b'.repeat(32)}.png`);
    assert.equal(w.row().business_logo_path, 'b'.repeat(32) + '.png');
    assert.deepEqual([...w.files.keys()], ['b'.repeat(32) + '.png'], 'the old file is gone');
  });

  it('refuses SVG, anything not an image, an empty or large file, and an account that is not a business', async () => {
    const w = world();
    assert.equal((await BP.uploadLogo({ supabase: w.client }, ME, SVG)).status, 400);
    assert.equal((await BP.uploadLogo({ supabase: w.client }, ME, new Uint8Array([1, 2, 3]))).status, 400);
    assert.equal((await BP.uploadLogo({ supabase: w.client }, ME, null)).status, 400);
    const big = new Uint8Array(BP.LOGO_MAX_BYTES + 1);
    big.set(PNG);
    assert.equal((await BP.uploadLogo({ supabase: w.client }, ME, big)).status, 400);
    const off = world({ is_business: false });
    assert.equal((await BP.uploadLogo({ supabase: off.client, randomId: rid }, ME, PNG)).status, 409);
    assert.equal(off.files.size, 0);
  });

  it('a failed write removes the file it just stored', async () => {
    const w = world();
    w.failUpdate.on = true;
    const r = await BP.uploadLogo({ supabase: w.client, randomId: rid }, ME, PNG);
    assert.equal(r.status, 500);
    assert.equal(w.files.size, 0);
  });

  it('is served only while it is the current logo of an open business', async () => {
    const name = 'b'.repeat(32) + '.png';
    const w = world({ business_logo_path: name });
    w.files.set(name, PNG);
    const ok = await BP.readLogo(w.client, name);
    assert.equal(ok.status, 200);
    assert.equal(ok.contentType, 'image/png');
    assert.equal((await BP.readLogo(w.client, '../../etc/passwd')).status, 404);
    assert.equal((await BP.readLogo(w.client, 'd'.repeat(32) + '.png')).status, 404, 'not anyone\'s current logo');
    w.row().is_business = false;
    assert.equal((await BP.readLogo(w.client, name)).status, 404, 'business turned off');
    w.row().is_business = true;
    w.row().deactivated_at = new Date().toISOString();
    assert.equal((await BP.readLogo(w.client, name)).status, 404, 'account closed');
  });

  it('can be removed, file and all', async () => {
    const name = 'b'.repeat(32) + '.png';
    const w = world({ business_logo_path: name });
    w.files.set(name, PNG);
    assert.equal((await BP.removeLogo({ supabase: w.client }, ME)).status, 200);
    assert.equal(w.row().business_logo_path, null);
    assert.equal(w.files.size, 0);
  });
});

describe('the business write cap', () => {
  it('allows 30 an hour per account, keyed by a hash of the account, and refuses when unreadable', async () => {
    const fake = createFakeSupabase({ external_pay_attempts: [] });
    for (let i = 0; i < 30; i += 1) assert.equal(await CL.takeAccountAttempt(fake.client, ME, 'business'), true);
    assert.equal(await CL.takeAccountAttempt(fake.client, ME, 'business'), false);
    assert.equal(await CL.takeAccountAttempt(fake.client, 'acc-other', 'business'), true, 'each account has its own');
    const keys = fake.db.tables.external_pay_attempts.map((r) => r.ip_key);
    assert.ok(keys.every((k) => /^business:acct:[0-9a-f]{64}$/.test(k) && !k.includes(ME)));
    const broken = { from: () => ({ select: () => ({ eq: () => ({ gte: async () => ({ count: null, error: { message: 'down' } }) }) }) }) };
    assert.equal(await CL.takeAccountAttempt(broken, ME, 'business'), false);
  });
});

describe('the routes', () => {
  const business = read('web/app/api/account/business/route.ts');
  const logo = read('web/app/api/account/business/logo/route.ts');
  const publicLogo = read('web/app/api/business/logo/[file]/route.ts');

  it('a profile save is the session\'s own account, from the site, capped, and only while Business is on', () => {
    const patch = business.slice(business.indexOf('export async function PATCH('));
    assert.match(patch, /const denied = rejectIfCrossOrigin\(req\);\s*if \(denied\) return denied;/);
    assert.match(patch, /const accountId = await getAccountIdFromCookie\(\);\s*if \(!accountId\) return NextResponse\.json\(\{ error: 'Not logged in' \}, \{ status: 401 \}\);/);
    assert.match(patch, /takeAccountAttempt\(supabase, accountId, 'business'\)/);
    assert.match(patch, /\.update\(checked\.patch\)\s*\.eq\('id', accountId\)\s*\.eq\('is_business', true\)/);
  });

  it('logo writes are the same, and the public read is capped and served as a plain image', () => {
    for (const method of ['POST', 'DELETE']) {
      const body = logo.slice(logo.indexOf(`export async function ${method}(`));
      assert.match(body, /rejectIfCrossOrigin\(req\)[\s\S]*?getAccountIdFromCookie\(\)[\s\S]*?takeAccountAttempt\(supabase, accountId, 'business'\)/, method);
    }
    assert.match(publicLogo, /takeCallerAttempt\(supabase, req\.headers, 'read'\)/);
    assert.match(publicLogo, /'X-Content-Type-Options': 'nosniff'/);
    assert.match(publicLogo, /'Content-Security-Policy': "default-src 'none'"/);
  });
});

describe('the profile card and the table', () => {
  it('never calls a business verified, and writes no English of its own', () => {
    const card = read('web/components/BusinessAccountPanel.tsx');
    assert.doesNotMatch(card, /business\.profile\.verified|>\s*Verified\s*</);
    assert.match(card, /t\('business\.profile\.unverified'\)/);
    assert.match(read('test/i18nCoverage.test.js'), /'components\/BusinessAccountPanel\.tsx',/);
  });

  it('the migration is additive, checks every field, and keeps the logo bucket private', () => {
    const sql = read('supabase/migrations/20261211130000_business_profile.sql');
    for (const col of ['business_name', 'business_category', 'business_description', 'business_logo_path', 'business_contact']) {
      assert.match(sql, new RegExp(`add column if not exists ${col} text;`), col);
    }
    assert.match(sql, /business_verification_status text not null default 'unverified'/);
    assert.match(sql, /check \(business_verification_status in \('unverified', 'verified'\)\)/);
    assert.match(sql, /business_logo_path ~ '\^\[a-f0-9\]\{32\}\\\.\(webp\|jpg\|png\)\$'/);
    assert.match(sql, /values \('business-logos', 'business-logos', false, 524288,/);
    assert.doesNotMatch(sql, /\bdrop (table|column)\b/i);
    // The database lists the same categories as the code.
    for (const c of BP.BUSINESS_CATEGORIES) assert.match(sql, new RegExp(`'${c}'`), c);
  });
});

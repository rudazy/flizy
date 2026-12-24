/**
 * The login lockout counts a wrong password and an unknown email the same way.
 *
 * Drives the real POST handler in web/app/api/auth/login/route.ts with the
 * real lockout code (web/lib/loginAttempts.ts), password checks
 * (web/lib/cryptoPin.ts) and address key (web/lib/clientIp.ts), against the
 * in-memory database. Only the outside world is stubbed: the database
 * client, sessions, emailed codes, the cross-origin check and next/server.
 *
 * What is pinned: for an unknown email, a v1 account and a v2 account, the
 * same sequence of statuses and bodies, the same login_attempts rows (the
 * email and address pair and the address alone) with the same counts, and
 * the lock on the same attempt.
 *
 * Run: node --test test/loginLockout.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const { createFakeSupabase } = require('./helpers/fakeSupabase');

const WEB = pathToFileURL(path.join(__dirname, '..', 'web') + path.sep).href;

const stub = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
const STUBS = {
  'lib/supabase.ts': 'export const getSupabase = () => globalThis.__loginTest.db;',
  'lib/cookies.ts': [
    'export async function createSession() { globalThis.__loginTest.sessions += 1; }',
    'export async function hasTrustedLoginDevice() { return true; }',
    'export async function revokeAllSessions() {}',
  ].join('\n'),
  'lib/emailVerify.ts': 'export async function issueEmailVerificationCode() { return { ok: true }; }\nexport async function consumeEmailVerificationCode() { return { ok: true }; }',
  'lib/requestOrigin.ts': 'export function rejectIfCrossOrigin() { return null; }',
  'lib/apiError.ts': "export function apiErrorBody() { return { error: 'Something went wrong' }; }",
  'lib/hashUpgrade.ts': 'export async function upgradeStoredHash() {}',
  'lib/publicAccount.ts': 'export function toPublicAccount(a) { return { email: a.email }; }',
  'lib/accountClosure.ts': "export function closureOf() { return 'open'; }\nexport function isMissingClosureColumn() { return false; }",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return stub('export const NextResponse = { json: (body, init = {}) => new Response(JSON.stringify(body), { status: init.status || 200, headers: { "content-type": "application/json" } }) };');
    }
    const parent = context.parentURL || '';
    let resolved;
    if (parent.startsWith(WEB) && specifier.startsWith('.') && !path.extname(specifier)) {
      const candidate = new URL(`${specifier}.ts`, parent);
      resolved = fs.existsSync(candidate) ? candidate.href : null;
    }
    const url = resolved || (specifier.startsWith('.') && parent ? new URL(specifier, parent).href : null);
    if (url && url.startsWith(WEB)) {
      const rel = url.slice(WEB.length);
      if (STUBS[rel]) return stub(STUBS[rel]);
      if (resolved) return nextResolve(resolved, context);
    }
    return nextResolve(specifier, context);
  },
});

let POST;
const RIGHT = 'Right-password-1';

/** A v1 hash exactly as the site wrote them before F2: "<salt>:<hash>", scrypt N 2^14. */
function v1Hash(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

before(async () => {
  ({ POST } = await import('../web/app/api/auth/login/route.ts'));
});

async function attempt(email, password) {
  const req = new Request('https://flizy.test/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
    body: JSON.stringify({ email, password }),
  });
  const res = await POST(req);
  const body = await res.json();
  return { status: res.status, error: body.error, code: body.code || null };
}

/** Six wrong guesses against a fresh database; what came back and what was counted. */
async function sixWrong(email, accounts) {
  globalThis.__loginTest = { db: createFakeSupabase({ accounts, login_attempts: [] }).client, sessions: 0 };
  const replies = [];
  for (let i = 0; i < 6; i += 1) replies.push(await attempt(email, 'wrong-guess'));
  const db = globalThis.__loginTest.db;
  const { data: rows } = await db.from('login_attempts').select('email_key, failed_attempts, locked_until');
  const counts = (rows || []).map((r) => [r.failed_attempts, r.locked_until !== null]).sort();
  return { replies, counts, sessions: globalThis.__loginTest.sessions };
}

describe('login lockout: a wrong password and an unknown email count the same', () => {
  let unknown;
  let v1;
  let v2;

  before(async () => {
    const { hashPassword } = await import('../web/lib/cryptoPin.ts');
    unknown = await sixWrong('nobody@flizy.test', []);
    v1 = await sixWrong('old@flizy.test', [{ id: 'acc-v1', email: 'old@flizy.test', password_hash: v1Hash(RIGHT), display_name: 'Old' }]);
    v2 = await sixWrong('new@flizy.test', [{ id: 'acc-v2', email: 'new@flizy.test', password_hash: await hashPassword(RIGHT), display_name: 'New' }]);
  });

  it('the same replies, attempt by attempt', () => {
    assert.deepEqual(v1.replies, unknown.replies);
    assert.deepEqual(v2.replies, unknown.replies);
  });

  it('the first guesses are the plain 401, and the lock lands on the same attempt', () => {
    const first = unknown.replies[0];
    assert.deepEqual(first, { status: 401, error: 'Invalid credentials', code: null });
    const lockedAt = unknown.replies.findIndex((r) => r.status === 429);
    assert.ok(lockedAt > 0, `locked on attempt ${lockedAt + 1}`);
    assert.equal(unknown.replies[lockedAt].code, 'LOGIN_LOCKED');
    assert.equal(v1.replies.findIndex((r) => r.status === 429), lockedAt);
  });

  it('the same counter rows: the pair and the address, with the same counts', () => {
    assert.equal(unknown.counts.length, 2, 'one pair row and one address row');
    assert.deepEqual(v1.counts, unknown.counts);
    assert.deepEqual(v2.counts, unknown.counts);
  });

  it('no session is created by a wrong guess', () => {
    assert.deepEqual([unknown.sessions, v1.sessions, v2.sessions], [0, 0, 0]);
  });

  it('a right password still signs in (the harness is not refusing everything)', async () => {
    globalThis.__loginTest = {
      db: createFakeSupabase({ accounts: [{ id: 'acc-ok', email: 'ok@flizy.test', password_hash: v1Hash(RIGHT), display_name: 'Ok' }], login_attempts: [] }).client,
      sessions: 0,
    };
    const reply = await attempt('ok@flizy.test', RIGHT);
    assert.equal(reply.status, 200);
    assert.equal(globalThis.__loginTest.sessions, 1);
  });
});

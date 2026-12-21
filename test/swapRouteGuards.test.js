/**
 * Both site swap routes take the same account lock as pay/swap
 * (tryAccountTxLock in web/lib/accountTxLock.ts), only after the session is
 * checked, and release it however the request ends. A closed or deactivated
 * account has no session: getAccountIdFromCookie returns null for it
 * (web/lib/cookies.ts), so it is refused with 401 before the lock.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

const ROUTES = [
  ['web/app/api/swap/execute/route.ts', 'swap'],
  ['web/app/api/swap/liquidity/route.ts', 'liquidity'],
];

describe('swap routes: session, then the account lock', () => {
  for (const [rel, kind] of ROUTES) {
    it(`${rel}: refuses without a session before taking the lock, and refuses a busy lock`, () => {
      const src = read(rel);
      const post = src.slice(src.indexOf('export async function POST('));
      const origin = post.indexOf('rejectIfCrossOrigin(req)');
      const session = post.indexOf('const accountId = await getAccountIdFromCookie();');
      const refused = post.indexOf("if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });");
      const lock = post.indexOf(`const lock = await tryAccountTxLock(supabase, accountId, '${kind}');`);
      assert.ok(origin > 0 && session > origin && refused > session && lock > refused, 'origin, session, 401, then lock');
      assert.match(post.slice(lock), /^const lock = await tryAccountTxLock\([^)]*\);\n\s+if \(!lock\.ok\) (\{\n\s+)?return NextResponse\.json\(\{ error: lock\.error \}, \{ status: 409 \}\);/);
      assert.match(post, /\} finally \{\n\s+await releaseAccountTxLock\(supabase, accountId\);/);
      assert.match(src, /import \{ tryAccountTxLock, releaseAccountTxLock \} from '\.\.\/\.\.\/\.\.\/\.\.\/lib\/accountTxLock\.ts';/);
    });
  }

  it('pay/swap uses the same lock helper', () => {
    assert.match(read('web/app/api/pay/swap/route.ts'), /await tryAccountTxLock\(supabase, payerId, 'pay'\);/);
  });

  it('a closed or deactivated account has no session on any route', () => {
    const src = read('web/lib/cookies.ts');
    assert.match(src, /const state = closureOf\(account\);\n\s+if \(state === 'deleted' \|\| state === 'deactivated'\) return null;/);
  });
});

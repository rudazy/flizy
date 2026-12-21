/**
 * The CSP report endpoint (web/app/api/csp-report, rules in
 * web/lib/cspReport.ts): reduces each report to directive, blocked origin and
 * page area, rate-limits, sends one Sentry event per distinct violation per
 * hour, and always answers 204 with no body.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let R;
before(async () => {
  R = await import('../web/lib/cspReport.ts');
});

const LEGACY = JSON.stringify({
  'csp-report': {
    'document-uri': 'https://flizy.app/claim/SECRET-CLAIM-TOKEN?ref=ada@example.com',
    'violated-directive': 'script-src-elem',
    'effective-directive': 'script-src-elem',
    'blocked-uri': 'https://evil.example.net/x.js?session=SECRET-SESSION',
    'original-policy': "script-src 'nonce-SECRETNONCE'",
    'script-sample': 'alert(document.cookie)',
  },
});

const REPORTING_API = JSON.stringify([
  { type: 'csp-violation', url: 'https://flizy.app/a/TOKEN', body: { effectiveDirective: 'script-src-elem', blockedURL: 'inline', documentURL: 'https://flizy.app/dashboard?x=1', sample: 'secret' } },
  { type: 'deprecation', body: { message: 'ignored' } },
]);

describe('report parsing', () => {
  it('keeps directive, blocked origin and first path segment only', () => {
    assert.deepEqual(R.parseViolations(LEGACY), [{ directive: 'script-src-elem', blocked: 'https://evil.example.net', page: '/claim/*' }]);
    assert.deepEqual(R.parseViolations(REPORTING_API), [{ directive: 'script-src-elem', blocked: 'inline', page: '/dashboard' }]);
  });

  it('never carries a token, query, sample or policy into the summary', () => {
    const text = [...R.parseViolations(LEGACY), ...R.parseViolations(REPORTING_API)].map(R.summarize).join('\n');
    for (const secret of ['SECRET', 'session', 'ada@example.com', 'cookie', 'nonce', 'TOKEN', '?']) {
      assert.ok(!text.includes(secret), secret);
    }
  });

  it('reduces odd values to safe forms', () => {
    assert.equal(R.blockedSource('data:text/javascript,alert(1)'), 'data:');
    assert.equal(R.blockedSource('eval'), 'eval');
    assert.equal(R.blockedSource('chrome-extension://abcdef/x.js'), 'chrome-extension:');
    assert.equal(R.blockedSource('not a url'), 'unknown');
    assert.equal(R.directiveName("script-src 'self'"), 'script-src');
    assert.equal(R.directiveName('<img onerror=x>'), 'unknown');
    assert.equal(R.pageArea('https://flizy.app/'), '/');
    assert.equal(R.pageArea('https://flizy.app/pay/<b>x</b>/y'), '/pay/*');
  });

  it('ignores malformed bodies and caps a batch', () => {
    assert.deepEqual(R.parseViolations('not json'), []);
    assert.deepEqual(R.parseViolations('{"other":1}'), []);
    const many = JSON.stringify(Array.from({ length: 50 }, () => ({ type: 'csp-violation', body: { effectiveDirective: 'img-src' } })));
    assert.equal(R.parseViolations(many).length, 10);
  });

  it('accepts only the report content types', () => {
    for (const t of ['application/csp-report', 'application/reports+json', 'application/json; charset=utf-8']) assert.equal(R.acceptedType(t), true, t);
    for (const t of ['text/plain', 'multipart/form-data', '', null]) assert.equal(R.acceptedType(t), false, String(t));
  });
});

describe('limits', () => {
  it('rate-limits per client and overall within a window, then resets', () => {
    let t = 0;
    const lim = R.makeLimiter({ perClient: 2, overall: 3, windowMs: 1000, now: () => t });
    assert.equal(lim.allow('a'), true);
    assert.equal(lim.allow('a'), true);
    assert.equal(lim.allow('a'), false, 'per client');
    assert.equal(lim.allow('b'), true);
    assert.equal(lim.allow('c'), false, 'overall');
    t = 1000;
    assert.equal(lim.allow('a'), true, 'new window');
  });

  it('reports a distinct violation once per window', () => {
    let t = 0;
    const d = R.makeDeduper({ windowMs: 1000, now: () => t });
    assert.equal(d.first('x'), true);
    assert.equal(d.first('x'), false);
    assert.equal(d.first('y'), true);
    t = 1000;
    assert.equal(d.first('x'), true);
  });

  it('stops reading a body past the cap', async () => {
    const big = new Blob(['x'.repeat(R.MAX_BODY_BYTES + 1)]).stream();
    assert.equal(await R.readCapped(big), null);
    const small = new Blob([LEGACY]).stream();
    assert.equal(await R.readCapped(small), LEGACY);
  });
});

describe('the endpoint', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app', 'api', 'csp-report', 'route.ts'), 'utf8').replace(/\r\n/g, '\n');

  it('always answers 204 with no body, and never echoes the report', () => {
    assert.match(src, /return new Response\(null, \{ status: 204, headers: \{ 'cache-control': 'no-store' \} \}\);/);
    const returns = src.match(/return [^;]+;/g) || [];
    for (const r of returns) assert.match(r, /return (noContent\(\)|new Response\(null,)/, r);
    assert.doesNotMatch(src, /Response\.json|new Response\((?!null)/);
  });

  it('checks type, size and rate before reading, and logs only the reduced summary', () => {
    const type = src.indexOf('acceptedType(');
    const size = src.indexOf('MAX_BODY_BYTES) return noContent()');
    const rate = src.indexOf('limiter.allow(');
    const body = src.indexOf('readCapped(request.body');
    assert.ok(type > 0 && size > type && rate > size && body > rate);
    assert.match(src, /console\.warn\(`\[csp\] \$\{line\}`\);/);
    assert.match(src, /Sentry\.captureMessage\(line,/);
    assert.match(src, /alert: 'csp_report_only'/);
  });
});

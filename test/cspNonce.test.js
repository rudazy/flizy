/**
 * Phase 1 of the nonce CSP: report-only. middleware.ts gives every page
 * request a fresh nonce and a Content-Security-Policy-Report-Only header with
 * the nonce policy (lib/contentSecurityPolicy.mjs), and passes the nonce to
 * Next.js through the request's report-only header. The enforced CSP in
 * next.config.mjs is unchanged.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const WEB = path.join(__dirname, '..', 'web');
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8').replace(/\r\n/g, '\n');

// Plain node does not resolve the extensionless 'next/server' that Next itself resolves.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next(pathToFileURL(path.join(WEB, 'node_modules', 'next', 'server.js')).href, context);
    return next(specifier, context);
  },
});

let csp;
let mw;
let NextRequest;
before(async () => {
  csp = await import('../web/lib/contentSecurityPolicy.mjs');
  mw = await import('../web/middleware.ts');
  ({ NextRequest } = await import(pathToFileURL(path.join(WEB, 'node_modules', 'next', 'server.js')).href));
});

const DSN = 'https://abc123@o1.ingest.sentry.io/42';
const NONCE = 'AAECAwQFBgcICQoLDA0ODw==';
const directives = (policy) => new Map(policy.split('; ').map((d) => [d.split(' ')[0], d]));

describe('report-only policy', () => {
  it('runs scripts by nonce and strict-dynamic, with no unsafe-inline', () => {
    const policy = csp.reportOnlyContentSecurityPolicy({ nonce: NONCE, dev: false, dsn: DSN, privy: true });
    const scriptSrc = directives(policy).get('script-src');
    assert.equal(scriptSrc, `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic' https://www.googletagmanager.com https://www.clarity.ms`);
    assert.doesNotMatch(scriptSrc, /unsafe-inline|unsafe-eval/);
    assert.match(policy, /; report-uri \/api\/csp-report$/);
  });

  it('copies every other directive from the enforced policy, so it is never looser', () => {
    for (const privy of [false, true]) {
      const enforced = directives(csp.contentSecurityPolicy({ dev: false, dsn: DSN, privy }));
      const ro = directives(csp.reportOnlyContentSecurityPolicy({ nonce: NONCE, dev: false, dsn: DSN, privy }));
      for (const [name, value] of enforced) {
        if (name === 'script-src' || name === 'upgrade-insecure-requests') continue;
        assert.equal(ro.get(name), value, name);
      }
      const extra = [...ro.keys()].filter((k) => !enforced.has(k));
      assert.deepEqual(extra, ['report-uri']);
    }
  });

  it('refuses a malformed nonce', () => {
    for (const bad of ['', 'short', "abc' 'unsafe-inline", 'a b c d e f g h i j k l m n']) {
      assert.throws(() => csp.reportOnlyContentSecurityPolicy({ nonce: bad, dev: false, dsn: '' }), /invalid nonce/);
    }
  });

  it('leaves the enforced policy exactly as it was', () => {
    const prod = csp.contentSecurityPolicy({ dev: false, dsn: '' });
    assert.match(prod, /script-src 'self' 'unsafe-inline' https:\/\/www\.googletagmanager\.com https:\/\/www\.clarity\.ms/);
    assert.doesNotMatch(prod, /nonce|strict-dynamic|report-uri/);
    const config = read('next.config.mjs');
    assert.match(config, /\{ key: 'Content-Security-Policy', value: csp \}/);
    assert.doesNotMatch(config, /Report-Only/);
  });
});

describe('middleware', () => {
  const run = (url = 'https://flizy.app/dashboard', headers = {}) => mw.middleware(new NextRequest(url, { headers }));

  it('gives every request a fresh nonce', () => {
    const seen = new Set();
    for (let i = 0; i < 50; i += 1) seen.add(run().headers.get('x-middleware-request-x-nonce'));
    assert.equal(seen.size, 50);
    for (const n of seen) assert.equal(csp.isValidNonce(n), true);
  });

  it('puts the same nonce in the response header and in the request Next reads', () => {
    const res = run();
    const nonce = res.headers.get('x-middleware-request-x-nonce');
    const header = res.headers.get('content-security-policy-report-only');
    assert.ok(header.includes(`'nonce-${nonce}'`));
    assert.equal(res.headers.get('x-middleware-request-content-security-policy-report-only'), header);
    assert.equal(res.headers.get('content-security-policy'), null, 'the enforced header is not set here');
  });

  it('drops a CSP header the client sent, so a request cannot choose the nonce', () => {
    const res = run('https://flizy.app/', { 'content-security-policy': "script-src 'nonce-attacker'" });
    const kept = String(res.headers.get('x-middleware-override-headers')).split(',');
    assert.ok(!kept.includes('content-security-policy'));
    assert.ok(!String(res.headers.get('content-security-policy-report-only')).includes('attacker'));
  });

  it('runs on pages only: not the API, static assets or files', () => {
    const { source } = mw.config.matcher[0];
    const re = new RegExp(`^${source}$`);
    for (const page of ['/', '/dashboard', '/claim/abc', '/developers/quickstart', '/u/ada']) assert.ok(re.test(page), page);
    for (const other of ['/api/csp-report', '/_next/static/chunks/a.js', '/_next/image', '/sw.js', '/robots.txt', '/og-flizy.jpg', '/developers/openapi.json']) {
      assert.ok(!re.test(other), other);
    }
  });
});

describe('the scripts we render carry the nonce', () => {
  it('root layout, dashboard layout and every analytics tag', () => {
    const root = read('app/layout.tsx');
    assert.match(root, /const nonce = \(await headers\(\)\)\.get\('x-nonce'\) \?\? undefined;/);
    assert.match(root, /<script nonce=\{nonce\} dangerouslySetInnerHTML=\{\{ __html: INSTALL_CAPTURE_JS \}\} \/>/);
    const dash = read('app/dashboard/layout.tsx');
    assert.match(dash, /<script nonce=\{nonce\} dangerouslySetInnerHTML=\{\{ __html: APPEARANCE_BOOT_SCRIPT \}\} \/>/);
    const tags = read('components/AnalyticsScripts.tsx');
    const scripts = tags.match(/<Script\b[\s\S]*?(\/>|>)/g) || [];
    assert.equal(scripts.length, 4);
    for (const s of scripts) assert.match(s, /nonce=\{nonce\}/, s);
  });

  it('no executable inline script is left without a nonce', () => {
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(WEB, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx$/.test(e.name)) files.push(rel);
      }
    };
    walk('app');
    walk('components');
    for (const rel of files) {
      for (const m of read(rel).matchAll(/<script\b[^>]*>/g)) {
        const tag = m[0];
        // JSON-LD is data, never executed, so a CSP does not apply to it.
        if (/type="application\/ld\+json"/.test(tag)) continue;
        assert.match(tag, /nonce=\{nonce\}/, `${rel}: ${tag}`);
      }
    }
  });

  it('the docs subpages render per request, so they can carry the nonce', () => {
    const page = read('app/developers/[...slug]/page.tsx');
    assert.match(page, /export const dynamic = 'force-dynamic';/);
    assert.doesNotMatch(page, /generateStaticParams|dynamicParams/);
    assert.match(page, /if \(!page \|\| page\.slug === 'introduction'\) notFound\(\);/);
  });
});

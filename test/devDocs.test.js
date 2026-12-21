/**
 * The Flizy Pay API docs at flizy.app/developers.
 *
 * Covers: the site's copy (web/lib/generated/devDocs.json) equals a fresh
 * derivation from docs-site/; every page parses, with a title and description
 * fit for search results; links move under /developers and must reach a page,
 * and only https leaves the site; syntax the renderer does not know fails
 * instead of showing wrong; nothing is rendered as raw HTML; the reference
 * covers every endpoint and object in the OpenAPI document; and every page is
 * in the sitemap and llms.txt, reachable from the footer and the Developers
 * tab, and static, with any other path a 404.
 *
 * Run: node --test test/devDocs.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildDevDocs, serialize, OUT } = require('../scripts/generate-dev-docs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const docs = JSON.parse(fs.readFileSync(OUT, 'utf8'));
const SLUGS = new Set(docs.pages.map((p) => p.slug));

let D;
before(async () => {
  D = await import('../web/lib/devDocs.ts');
});

describe('the site\'s copy of the docs', () => {
  it('equals a fresh derivation from docs-site/', () => {
    assert.equal(fs.readFileSync(OUT, 'utf8'), serialize(buildDevDocs()), 'stale. Run: node scripts/generate-dev-docs.js');
  });

  it('holds every page in docs.json, in its order, and the OpenAPI document', () => {
    const nav = JSON.parse(read('docs-site/docs.json')).navigation.tabs.find((t) => t.tab === 'Documentation');
    assert.deepEqual(docs.pages.map((p) => p.slug), nav.groups.flatMap((g) => g.pages));
    assert.deepEqual(docs.openapi, JSON.parse(read('docs-site/openapi.json')));
  });
});

describe('every page', () => {
  it('parses, with a title and a description fit for search results', () => {
    for (const p of docs.pages) {
      const blocks = D.parseBlocks(p.body, SLUGS);
      assert.ok(blocks.length > 0, p.slug);
      assert.ok(`${p.title} | Flizy Pay API`.length <= 60, `${p.slug}: title too long for search results`);
      assert.ok(p.description.length >= 30 && p.description.length <= 155, `${p.slug}: description ${p.description.length} characters`);
    }
  });

  it('keeps what the guides depend on: the payout states, the quickstart steps, the code tabs', () => {
    const blocks = (slug) => D.parseBlocks(docs.pages.find((p) => p.slug === slug).body, SLUGS);
    const states = blocks('guides/payouts').find((b) => b.t === 'states');
    assert.ok(states.transitions.some((t) => t.from === 'start' && t.to === 'accepted'));
    assert.ok(states.transitions.some((t) => t.from === 'refund_pending' && t.to === 'refunded'));
    const steps = blocks('quickstart').find((b) => b.t === 'steps');
    assert.deepEqual(steps.steps.map((s) => s.title), ['Check your key', 'Send a payout', 'Create a checkout', 'Add a webhook endpoint']);
    // The three calls each come in curl, JavaScript and Python.
    assert.ok(steps.steps.slice(0, 3).every((s) => s.blocks.some((b) => b.t === 'codeGroup' && b.blocks.length === 3)));
    const cards = blocks('introduction').find((b) => b.t === 'cards');
    assert.deepEqual(cards.cards.map((c) => c.href), ['/developers/quickstart', '/developers/guides/payouts', '/developers/guides/checkouts', '/developers/guides/webhooks']);
  });
});

describe('links', () => {
  it('a docs path moves under /developers; https leaves the site; nothing else is allowed', () => {
    assert.deepEqual(D.docsHref('/quickstart', SLUGS), { href: '/developers/quickstart', external: false });
    assert.deepEqual(D.docsHref('/guides/payouts#fees', SLUGS), { href: '/developers/guides/payouts#fees', external: false });
    assert.deepEqual(D.docsHref('/introduction', SLUGS), { href: '/developers', external: false });
    assert.deepEqual(D.docsHref('https://faucet.giwa.io', SLUGS), { href: 'https://faucet.giwa.io', external: true });
    for (const bad of ['/no-such-page', 'javascript:alert(1)', 'http://example.com', '//evil.example', 'quickstart', '/guides/payouts/../../x']) {
      assert.throws(() => D.docsHref(bad, SLUGS), D.DocsSyntaxError, bad);
    }
  });

  it('inline: code, bold and links; a bracket that is not a link stays text', () => {
    assert.deepEqual(D.parseInline('Use `GET /me` **now** [here](/errors). [x] stays', SLUGS), [
      { t: 'text', text: 'Use ' },
      { t: 'code', text: 'GET /me' },
      { t: 'text', text: ' ' },
      { t: 'strong', children: [{ t: 'text', text: 'now' }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: '/developers/errors', external: false, children: [{ t: 'text', text: 'here' }] },
      { t: 'text', text: '. [x] stays' },
    ]);
  });
});

describe('syntax it does not know fails, rather than showing wrong', () => {
  const bad = {
    'a component it has no renderer for': '<Warning>\n  Careful\n</Warning>\n',
    'inline markup': 'Text with <b>html</b>.\n',
    'a raw script tag': '<script>alert(1)</script>\n',
    'an unclosed code block': '```bash\necho hi\n',
    'a table row with the wrong number of cells': '| a | b |\n|---|---|\n| 1 |\n',
    'a table with no separator row': '| a | b |\n| 1 | 2 |\n',
    'a # heading (the title is the frontmatter\'s)': '# Title\n',
    'a mermaid diagram other than a state diagram': '```mermaid\nflowchart LR\n  a --> b\n```\n',
    'an unclosed inline code span': 'Use `this\n',
    'a CodeGroup with an untitled block': '<CodeGroup>\n```bash\nls\n```\n</CodeGroup>\n',
    'a link to no page': 'See [this](/nowhere).\n',
  };
  for (const [what, body] of Object.entries(bad)) {
    it(what, () => assert.throws(() => D.parseBlocks(body, SLUGS), D.DocsSyntaxError));
  }
});

describe('rendering', () => {
  const files = [
    'web/components/DevDocs.tsx',
    'web/components/DevCodeTabs.tsx',
    'web/components/DevDocsNav.tsx',
    'web/components/DevDocArticle.tsx',
    'web/app/developers/layout.tsx',
    'web/app/developers/page.tsx',
    'web/app/developers/[...slug]/page.tsx',
    'web/app/developers/reference/page.tsx',
  ];

  it('never renders anything as raw HTML', () => {
    for (const f of files) assert.doesNotMatch(read(f), /dangerouslySetInnerHTML|innerHTML/, f);
  });

  it('an external link opens apart from the site and passes no referrer', () => {
    assert.match(read('web/components/DevDocs.tsx'), /target="_blank" rel="noopener noreferrer"/);
  });

  it('every page renders per request (for the CSP nonce); any other path is a 404', () => {
    const src = read('web/app/developers/[...slug]/page.tsx');
    assert.match(src, /export const dynamic = 'force-dynamic';/);
    assert.match(src, /if \(!page \|\| page\.slug === 'introduction'\) notFound\(\);/);
    assert.match(read('web/app/developers/openapi.json/route.ts'), /export const dynamic = 'force-static';/);
  });
});

describe('the reference', () => {
  it('covers every endpoint and object in the OpenAPI document, every $ref resolved', () => {
    const ops = D.operations(docs.openapi);
    const expected = Object.entries(docs.openapi.paths).flatMap(([p, ms]) => Object.keys(ms).map((m) => `${m.toUpperCase()} ${p}`));
    assert.deepEqual(ops.map((o) => `${o.method} ${o.path}`), expected);
    for (const o of ops) {
      assert.ok(o.summary && o.description, o.id);
      assert.ok(o.responses.every((r) => r.description), o.id);
    }
    assert.deepEqual(D.schemas(docs.openapi).map((s) => s.name), Object.keys(docs.openapi.components.schemas));
    // Every description the reference shows parses.
    for (const o of ops) {
      D.parseInline(o.description, SLUGS);
      for (const p of o.parameters) D.parseInline(p.description, SLUGS);
    }
    for (const s of D.schemas(docs.openapi)) for (const p of s.properties) D.parseInline(p.description, SLUGS);
  });

  it('types read as words', () => {
    const spec = docs.openapi;
    assert.equal(D.typeText(spec, { type: ['string', 'null'] }), 'string or null');
    assert.equal(D.typeText(spec, { $ref: '#/components/schemas/Payout' }), 'Payout');
    assert.equal(D.typeText(spec, { type: 'array', items: { $ref: '#/components/schemas/Payout' } }), 'array of Payout');
    assert.throws(() => D.resolveRef(spec, { $ref: '#/components/schemas/Missing' }), D.DocsSyntaxError);
  });
});

describe('finding the docs', () => {
  const paths = ['/developers', ...docs.pages.filter((p) => p.slug !== 'introduction').map((p) => `/developers/${p.slug}`), '/developers/reference'];

  it('every page is in the sitemap, and robots lets crawlers in', () => {
    const sitemap = read('web/app/sitemap.ts');
    assert.match(sitemap, /\.\.\.\[\.\.\.DOCS_PAGES\.map\(\(p\) => p\.path\), REFERENCE\.path\]\.map\(/);
    assert.doesNotMatch(read('web/app/robots.ts'), /'\/developers/);
  });

  it('llms.txt lists every page and the OpenAPI document', () => {
    const llms = read('web/public/llms.txt');
    for (const p of [...paths, '/developers/openapi.json']) assert.ok(llms.includes(`https://flizy.app${p} : `), p);
  });

  it('the header links to them from md up, where it has room', () => {
    assert.match(read('web/components/SiteHeader.tsx'), /<Link href="\/developers" className="nav-link !hidden md:!inline-flex">\s*\{t\('site\.developers'\)\}\s*<\/Link>/);
  });

  it('the footer and the Developers tab link to them', () => {
    assert.match(read('web/components/SiteFooter.tsx'), /<Link href="\/developers" className=\{TEXT_LINK\}>\s*Developers\s*<\/Link>/);
    const tab = read('web/components/AccountDevelopers.tsx');
    assert.equal((tab.match(/<a href="\/developers"[^>]*>Read the API docs<\/a>/g) || []).length, 2, 'before and after a platform exists');
  });
});

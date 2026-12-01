/**
 * Regenerate the Flizy Pay API docs the site serves at /developers.
 *
 * The docs are written once, in docs-site/ (Mintlify MDX, with the navigation
 * in docs-site/docs.json and the reference in docs-site/openapi.json). The
 * site builds from web/ alone, so this copies them, in navigation order, into
 * web/lib/generated/devDocs.json, which web/lib/devDocs.ts renders. The copy
 * cannot rot unnoticed: test/devDocs.test.js re-derives it and fails when the
 * committed file no longer matches docs-site/.
 *
 * Usage (Windows CMD):
 *   node scripts\generate-dev-docs.js
 *   node scripts\generate-dev-docs.js --check
 *
 * --check writes nothing and exits 1 on drift. Exit 0 = the copy is current.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'docs-site');
const OUT = path.join(ROOT, 'web', 'lib', 'generated', 'devDocs.json');
const REGENERATE = 'node scripts/generate-dev-docs.js';

/** title and description from a page's frontmatter, and the body after it. */
function splitPage(text, slug) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${slug}: no frontmatter`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z]+):\s*"(.*)"\s*$/.exec(line);
    if (!kv) throw new Error(`${slug}: frontmatter line not understood: ${line}`);
    meta[kv[1]] = kv[2];
  }
  if (!meta.title || !meta.description) throw new Error(`${slug}: frontmatter needs title and description`);
  return { title: meta.title, description: meta.description, body: m[2].replace(/\r\n/g, '\n').trim() + '\n' };
}

/** The docs as the site serves them. Pure: reads docs-site/, writes nothing. */
function buildDevDocs() {
  const nav = JSON.parse(fs.readFileSync(path.join(SOURCE, 'docs.json'), 'utf8'));
  const tab = (nav.navigation && nav.navigation.tabs || []).find((t) => t.tab === 'Documentation');
  if (!tab) throw new Error('docs.json has no Documentation tab');
  const groups = [];
  const pages = [];
  for (const g of tab.groups) {
    groups.push({ group: g.group, pages: [...g.pages] });
    for (const slug of g.pages) {
      if (!/^[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(slug)) throw new Error(`page slug not allowed: ${slug}`);
      const text = fs.readFileSync(path.join(SOURCE, `${slug}.mdx`), 'utf8');
      pages.push({ slug, group: g.group, ...splitPage(text, slug) });
    }
  }
  const openapi = JSON.parse(fs.readFileSync(path.join(SOURCE, 'openapi.json'), 'utf8'));
  return { name: nav.name, groups, pages, openapi };
}

function serialize(docs) {
  return JSON.stringify(docs, null, 2) + '\n';
}

function main() {
  const next = serialize(buildDevDocs());
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;
  const rel = path.relative(ROOT, OUT).split(path.sep).join('/');
  if (current === next) {
    console.log(`  up to date  ${rel}`);
    return;
  }
  if (process.argv.includes('--check')) {
    console.error(`  stale       ${rel}\n\nRun ${REGENERATE} and commit the result.\n`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, next);
  console.log(`  ${current === null ? 'created' : 'updated'}     ${rel}`);
}

// Compare resolved paths rather than require.main: the latter is unreliable on
// Windows in some launch contexts, and this script is run directly from CMD.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main();
}

module.exports = { buildDevDocs, serialize, OUT, REGENERATE };

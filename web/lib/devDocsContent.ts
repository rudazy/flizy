import docs from './generated/devDocs.json';
import { pagePath, parseBlocks, type Block, type OpenApi } from './devDocs';

/**
 * The generated Flizy Pay API docs (scripts/generate-dev-docs.js), parsed for
 * the /developers pages. Read at build time: every page is static.
 */

export type DocsPage = { slug: string; group: string; title: string; description: string; path: string; blocks: Block[] };

export const SLUGS: ReadonlySet<string> = new Set(docs.pages.map((p) => p.slug));

export const DOCS_PAGES: DocsPage[] = docs.pages.map((p) => ({
  slug: p.slug,
  group: p.group,
  title: p.title,
  description: p.description,
  path: pagePath(p.slug),
  blocks: parseBlocks(p.body, SLUGS),
}));

export const OPENAPI = docs.openapi as unknown as OpenApi;

/** The API reference page, generated from OPENAPI. */
export const REFERENCE = { title: 'API reference', path: '/developers/reference', description: 'Every Flizy Pay API endpoint, its parameters, request body and answers, and every object it returns.' };

/** The sidebar: docs.json's groups, then the reference. */
export const DOCS_NAV: Array<{ group: string; links: Array<{ title: string; path: string }> }> = [
  ...docs.groups.map((g) => ({
    group: g.group,
    links: g.pages.map((slug) => {
      const page = DOCS_PAGES.find((p) => p.slug === slug)!;
      return { title: page.title, path: page.path };
    }),
  })),
  { group: 'Reference', links: [{ title: REFERENCE.title, path: REFERENCE.path }, { title: 'OpenAPI document', path: '/developers/openapi.json' }] },
];

export function docsPage(slug: string): DocsPage | null {
  return DOCS_PAGES.find((p) => p.slug === slug) ?? null;
}

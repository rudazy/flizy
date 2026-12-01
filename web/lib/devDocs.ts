/**
 * The Flizy Pay API docs at /developers: the pages are docs-site/*.mdx, copied
 * into web/lib/generated/devDocs.json by scripts/generate-dev-docs.js, and this
 * turns each into blocks the site renders (components/DevDocs.tsx).
 *
 * It reads only what those pages use: headings, paragraphs, lists, tables,
 * code blocks (with a title, or grouped in a CodeGroup), a mermaid state
 * diagram, and the Card, CardGroup, Steps and Step components; inline code,
 * bold and links. Anything else throws, so a page written with syntax this
 * does not know fails the tests and the build instead of showing wrong.
 * Nothing here is ever turned into HTML: the renderer builds React elements,
 * which escape every string.
 *
 * Pure: no filesystem, no environment. test/devDocs.test.js parses every page.
 */

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'strong'; children: Inline[] }
  | { t: 'link'; href: string; external: boolean; children: Inline[] };

export type Block =
  | { t: 'heading'; level: 2 | 3 | 4; id: string; text: Inline[] }
  | { t: 'paragraph'; text: Inline[] }
  | { t: 'list'; ordered: boolean; items: Inline[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'code'; lang: string; title: string | null; code: string }
  | { t: 'codeGroup'; blocks: Array<{ lang: string; title: string; code: string }> }
  | { t: 'states'; transitions: Array<{ from: string; to: string }> }
  | { t: 'cards'; cards: Array<{ title: string; href: string; text: Inline[] }> }
  | { t: 'steps'; steps: Array<{ title: string; blocks: Block[] }> };

export class DocsSyntaxError extends Error {}

/** Where the docs live on the site. */
export const DOCS_BASE = '/developers';

/** A heading's anchor: lowercase words joined by dashes. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A link as the site serves it. A docs path (/quickstart, /guides/payouts)
 * moves under /developers and must be a page that exists; https stays as it
 * is; anything else throws.
 */
export function docsHref(href: string, slugs: ReadonlySet<string>): { href: string; external: boolean } {
  if (/^https:\/\/[^\s]+$/.test(href)) return { href, external: true };
  const m = /^\/([a-z0-9-]+(?:\/[a-z0-9-]+)?)(#[a-z0-9-]+)?$/.exec(href);
  if (m && slugs.has(m[1])) return { href: `${DOCS_BASE}${m[1] === 'introduction' ? '' : `/${m[1]}`}${m[2] || ''}`, external: false };
  throw new DocsSyntaxError(`link not allowed or to no page: ${href}`);
}

/** Inline text: `code`, **bold** and [text](href); everything else is text. */
export function parseInline(src: string, slugs: ReadonlySet<string>): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end < 0) throw new DocsSyntaxError(`unclosed inline code: ${src.slice(i, i + 40)}`);
      flush();
      out.push({ t: 'code', text: src.slice(i + 1, end) });
      i = end + 1;
    } else if (src.startsWith('**', i)) {
      const end = src.indexOf('**', i + 2);
      if (end < 0) throw new DocsSyntaxError(`unclosed bold: ${src.slice(i, i + 40)}`);
      flush();
      out.push({ t: 'strong', children: parseInline(src.slice(i + 2, end), slugs) });
      i = end + 2;
    } else if (ch === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(src.slice(i));
      if (!m) {
        text += ch;
        i += 1;
        continue;
      }
      flush();
      const link = docsHref(m[2], slugs);
      out.push({ t: 'link', href: link.href, external: link.external, children: parseInline(m[1], slugs) });
      i += m[0].length;
    } else if (ch === '<') {
      throw new DocsSyntaxError(`inline markup not allowed: ${src.slice(i, i + 40)}`);
    } else {
      text += ch;
      i += 1;
    }
  }
  flush();
  return out;
}

/** Lines with their common indentation removed. */
function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(cut));
}

/** Split a table row into cells, keeping a | inside `code` in its cell. */
function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  let inCode = false;
  for (const ch of inner) {
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  if (!m) throw new DocsSyntaxError(`${tag} needs ${name}`);
  return m[1];
}

/** The children of a component, from after its opening line to its closing tag. */
function takeComponent(lines: string[], start: number, name: string): { inner: string[]; next: number } {
  const close = `</${name}>`;
  let depth = 0;
  for (let j = start + 1; j < lines.length; j++) {
    const line = lines[j].trim();
    if (new RegExp(`^<${name}[ >]`).test(line)) depth += 1;
    if (line === close) {
      if (depth === 0) return { inner: dedent(lines.slice(start + 1, j)), next: j + 1 };
      depth -= 1;
    }
  }
  throw new DocsSyntaxError(`unclosed <${name}>`);
}

const STATE_LINE = /^\s*(\[\*\]|[a-z_]+)\s*-->\s*([a-z_]+)\s*$/;

/** The blocks of one page body. Throws DocsSyntaxError on anything it does not know. */
export function parseBlocks(body: string, slugs: ReadonlySet<string>): Block[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const isBlank = (l: string) => l.trim() === '';
  const startsBlock = (l: string) => /^(#{2,4} |```|\||- |\d+\. |<)/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    const heading = /^(#{2,4}) (.+)$/.exec(line);
    if (heading) {
      blocks.push({ t: 'heading', level: heading[1].length as 2 | 3 | 4, id: slugify(heading[2]), text: parseInline(heading[2], slugs) });
      i += 1;
      continue;
    }
    if (/^# /.test(line)) throw new DocsSyntaxError('a page title comes from the frontmatter, not a # heading');

    const fence = /^```([a-z]*)(?: (.+))?$/.exec(line);
    if (fence) {
      const end = lines.indexOf('```', i + 1);
      if (end < 0) throw new DocsSyntaxError(`unclosed code block after: ${line}`);
      const code = lines.slice(i + 1, end).join('\n');
      if (fence[1] === 'mermaid') {
        const body = lines.slice(i + 1, end).filter((l) => l.trim());
        if (body[0]?.trim() !== 'stateDiagram-v2') throw new DocsSyntaxError('only a mermaid stateDiagram-v2 is supported');
        const transitions = body.slice(1).map((l) => {
          const m = STATE_LINE.exec(l);
          if (!m) throw new DocsSyntaxError(`state diagram line not understood: ${l}`);
          return { from: m[1] === '[*]' ? 'start' : m[1], to: m[2] };
        });
        blocks.push({ t: 'states', transitions });
      } else {
        blocks.push({ t: 'code', lang: fence[1] || 'text', title: fence[2] || null, code });
      }
      i = end + 1;
      continue;
    }

    if (line.startsWith('|')) {
      const rows: string[] = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      if (rows.length < 2 || !/^\|[\s:|-]+\|$/.test(rows[1].trim())) throw new DocsSyntaxError(`table without a separator row: ${rows[0]}`);
      const head = tableCells(rows[0]);
      const body = rows.slice(2).map(tableCells);
      for (const r of body) if (r.length !== head.length) throw new DocsSyntaxError(`table row has ${r.length} cells, header ${head.length}: ${r.join(' | ')}`);
      blocks.push({ t: 'table', head: head.map((c) => parseInline(c, slugs)), rows: body.map((r) => r.map((c) => parseInline(c, slugs))) });
      continue;
    }

    const listItem = /^(- |\d+\. )(.*)$/.exec(line);
    if (listItem) {
      const ordered = listItem[1] !== '- ';
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^(- |\d+\. )(.*)$/.exec(lines[i]);
        if (m && (m[1] !== '- ') === ordered) {
          items.push(m[2]);
          i += 1;
        } else if (items.length && /^ {2,}\S/.test(lines[i])) {
          items[items.length - 1] += ` ${lines[i].trim()}`;
          i += 1;
        } else break;
      }
      blocks.push({ t: 'list', ordered, items: items.map((s) => parseInline(s, slugs)) });
      continue;
    }

    const tag = /^<([A-Za-z]+)(\s[^>]*)?>$/.exec(line.trim());
    if (tag) {
      const name = tag[1];
      const { inner, next } = takeComponent(lines, i, name);
      if (name === 'CardGroup') {
        const cards: Array<{ title: string; href: string; text: Inline[] }> = [];
        let j = 0;
        while (j < inner.length) {
          if (isBlank(inner[j])) {
            j += 1;
            continue;
          }
          if (!/^<Card\s/.test(inner[j].trim())) throw new DocsSyntaxError(`a CardGroup holds Cards only: ${inner[j]}`);
          const card = takeComponent(inner, j, 'Card');
          const href = docsHref(attr(inner[j], 'href'), slugs);
          cards.push({ title: attr(inner[j], 'title'), href: href.href, text: parseInline(card.inner.join(' ').trim(), slugs) });
          j = card.next;
        }
        blocks.push({ t: 'cards', cards });
      } else if (name === 'Steps') {
        const steps: Array<{ title: string; blocks: Block[] }> = [];
        let j = 0;
        while (j < inner.length) {
          if (isBlank(inner[j])) {
            j += 1;
            continue;
          }
          if (!/^<Step\s/.test(inner[j].trim())) throw new DocsSyntaxError(`Steps holds Step only: ${inner[j]}`);
          const step = takeComponent(inner, j, 'Step');
          steps.push({ title: attr(inner[j], 'title'), blocks: parseBlocks(step.inner.join('\n'), slugs) });
          j = step.next;
        }
        blocks.push({ t: 'steps', steps });
      } else if (name === 'CodeGroup') {
        const group = parseBlocks(inner.join('\n'), slugs);
        const codes = group.map((b) => {
          if (b.t !== 'code' || !b.title) throw new DocsSyntaxError('a CodeGroup holds titled code blocks only');
          return { lang: b.lang, title: b.title, code: b.code };
        });
        blocks.push({ t: 'codeGroup', blocks: codes });
      } else {
        throw new DocsSyntaxError(`component not supported: <${name}>`);
      }
      i = next;
      continue;
    }
    if (line.trim().startsWith('<')) throw new DocsSyntaxError(`markup not supported: ${line.trim()}`);
    if (/^\s/.test(line)) throw new DocsSyntaxError(`indented text outside a component: ${line}`);

    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])) para.push(lines[i++].trim());
    blocks.push({ t: 'paragraph', text: parseInline(para.join(' '), slugs) });
  }
  return blocks;
}

/** A page's path on the site: the introduction is /developers itself. */
export function pagePath(slug: string): string {
  return slug === 'introduction' ? DOCS_BASE : `${DOCS_BASE}/${slug}`;
}

// ---- The API reference, from docs-site/openapi.json -----------------------

type Json = Record<string, unknown>;
export type OpenApi = { info: Json; servers?: Array<{ url: string }>; tags?: Array<{ name: string; description?: string }>; paths: Record<string, Record<string, Json>>; components: Record<string, Record<string, Json>> };

/** Follow a local $ref (#/components/<kind>/<name>), once or more. */
export function resolveRef<T = Json>(spec: OpenApi, node: unknown): T {
  let cur = node as Json;
  for (let n = 0; n < 8 && cur && typeof cur.$ref === 'string'; n++) {
    const m = /^#\/components\/([A-Za-z]+)\/([A-Za-z0-9_]+)$/.exec(cur.$ref as string);
    if (!m || !spec.components[m[1]]?.[m[2]]) throw new DocsSyntaxError(`unresolved $ref ${String(cur.$ref)}`);
    cur = spec.components[m[1]][m[2]] as Json;
  }
  return cur as T;
}

/** A schema's name when it is a $ref to one, else null. */
export function refName(node: unknown): string | null {
  const ref = (node as Json | null)?.$ref;
  const m = typeof ref === 'string' ? /^#\/components\/schemas\/([A-Za-z0-9_]+)$/.exec(ref) : null;
  return m ? m[1] : null;
}

/** A schema's type in words: "string", "string or null", "array of Payout", "Asset". */
export function typeText(spec: OpenApi, node: unknown): string {
  const name = refName(node);
  if (name) return name;
  const s = node as Json;
  if (!s) return 'any';
  const types = Array.isArray(s.type) ? (s.type as string[]) : s.type ? [String(s.type)] : [];
  const words = types.map((t) => (t === 'array' ? `array of ${typeText(spec, s.items)}` : t));
  return words.length ? words.join(' or ') : 'any';
}

export type Operation = {
  method: string;
  path: string;
  id: string;
  tag: string;
  summary: string;
  description: string;
  parameters: Array<{ name: string; in: string; required: boolean; type: string; description: string }>;
  body: { schema: string | null; example: unknown } | null;
  responses: Array<{ status: string; description: string; schema: string | null }>;
};

/** Every operation, in the spec's order, with refs resolved for display. */
export function operations(spec: OpenApi): Operation[] {
  const out: Operation[] = [];
  for (const [p, methods] of Object.entries(spec.paths)) {
    for (const [method, raw] of Object.entries(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const op = raw as Json;
      const params = ((op.parameters as unknown[]) || []).map((x) => resolveRef(spec, x));
      const body = op.requestBody ? resolveRef(spec, op.requestBody) : null;
      const bodyJson = body ? ((body.content as Json)?.['application/json'] as Json) : null;
      out.push({
        method: method.toUpperCase(),
        path: p,
        id: String(op.operationId || slugify(`${method} ${p}`)),
        tag: String(((op.tags as string[]) || ['API'])[0]),
        summary: String(op.summary || ''),
        description: String(op.description || ''),
        parameters: params.map((x) => ({
          name: String(x.name),
          in: String(x.in),
          required: x.required === true,
          type: typeText(spec, x.schema),
          description: String(x.description || ''),
        })),
        body: bodyJson ? { schema: refName(bodyJson.schema), example: bodyJson.example ?? null } : null,
        responses: Object.entries((op.responses as Json) || {}).map(([status, r]) => {
          const res = resolveRef(spec, r);
          const json = (res.content as Json)?.['application/json'] as Json | undefined;
          return { status, description: String(res.description || ''), schema: json ? refName(json.schema) ?? typeText(spec, json.schema) : null };
        }),
      });
    }
  }
  return out;
}

export type SchemaView = {
  name: string;
  description: string;
  enumValues: unknown[] | null;
  type: string;
  properties: Array<{ name: string; type: string; required: boolean; description: string; values: unknown[] | null }>;
};

/** Every named schema, for the reference's Objects section. */
export function schemas(spec: OpenApi): SchemaView[] {
  return Object.entries(spec.components.schemas || {}).map(([name, raw]) => {
    const s = raw as Json;
    const required = new Set((s.required as string[]) || []);
    return {
      name,
      description: String(s.description || ''),
      enumValues: Array.isArray(s.enum) ? (s.enum as unknown[]) : null,
      type: typeText(spec, s),
      properties: Object.entries((s.properties as Json) || {}).map(([prop, v]) => {
        const p = v as Json;
        return {
          name: prop,
          type: typeText(spec, p),
          required: required.has(prop),
          description: String(p.description || ''),
          values: Array.isArray(p.enum) ? (p.enum as unknown[]) : null,
        };
      }),
    };
  });
}

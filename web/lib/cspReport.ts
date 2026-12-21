/**
 * CSP violation reports from the report-only policy (middleware.ts,
 * app/api/csp-report). Pure helpers, so the endpoint's rules are testable.
 *
 * A report is untrusted input from any browser, or from anyone imitating one.
 * Only three things are kept, each reduced to something that carries no
 * personal data or secret:
 *   directive  the violated directive's name, e.g. script-src-elem
 *   blocked    the blocked resource's origin, or a keyword (inline, eval)
 *   page       the page's first path segment only (/dashboard, /claim/*):
 *              deeper segments can be claim tokens, pay codes or approval ids,
 *              and the query string is dropped entirely
 * Nothing else from the report is read, stored or echoed.
 */

/** Largest body read. A real report is well under 2 KB. */
export const MAX_BODY_BYTES = 8 * 1024;

/** Most violations taken from one request (a report batch). */
const MAX_PER_REQUEST = 10;

const KEYWORDS = new Set(['inline', 'eval', 'wasm-eval', 'self', 'data', 'blob', 'trusted-types-policy', 'trusted-types-sink']);

export type Violation = { directive: string; blocked: string; page: string };

/** The content types browsers send reports with. */
export function acceptedType(contentType: string | null): boolean {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  return type === 'application/csp-report' || type === 'application/reports+json' || type === 'application/json';
}

export function directiveName(raw: unknown): string {
  const name = String(raw ?? '').trim().split(/\s+/)[0].toLowerCase();
  return /^[a-z][a-z-]{2,39}$/.test(name) ? name : 'unknown';
}

export function blockedSource(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return 'unknown';
  const lower = value.toLowerCase();
  if (KEYWORDS.has(lower)) return lower;
  try {
    const url = new URL(value);
    if (['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol)) return url.origin;
    // data:, blob:, extension schemes: the scheme alone, never the payload.
    return /^[a-z][a-z0-9+.-]{0,30}:$/.test(url.protocol) ? url.protocol : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function pageArea(raw: unknown): string {
  try {
    const url = new URL(String(raw ?? ''));
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length === 0) return '/';
    const first = parts[0].replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'unknown';
    return parts.length > 1 ? `/${first}/*` : `/${first}`;
  } catch {
    return 'unknown';
  }
}

type Raw = Record<string, unknown>;

function fromLegacy(report: Raw): Violation {
  return {
    directive: directiveName(report['effective-directive'] ?? report['violated-directive']),
    blocked: blockedSource(report['blocked-uri']),
    page: pageArea(report['document-uri']),
  };
}

function fromReportingApi(body: Raw): Violation {
  return {
    directive: directiveName(body.effectiveDirective ?? body.violatedDirective),
    blocked: blockedSource(body.blockedURL ?? body.blockedURI),
    page: pageArea(body.documentURL ?? body.documentURI),
  };
}

/** The violations in a report body, reduced. Anything malformed yields none. */
export function parseViolations(text: string): Violation[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const out: Violation[] = [];
  if (data && typeof data === 'object' && !Array.isArray(data) && (data as Raw)['csp-report'] && typeof (data as Raw)['csp-report'] === 'object') {
    out.push(fromLegacy((data as Raw)['csp-report'] as Raw));
  } else if (Array.isArray(data)) {
    for (const item of data.slice(0, MAX_PER_REQUEST)) {
      if (item && typeof item === 'object' && (item as Raw).type === 'csp-violation' && (item as Raw).body && typeof (item as Raw).body === 'object') {
        out.push(fromReportingApi((item as Raw).body as Raw));
      }
    }
  }
  return out.slice(0, MAX_PER_REQUEST);
}

/** One line for logs and Sentry. Built only from the reduced fields. */
export function summarize(v: Violation): string {
  return `csp report-only: ${v.directive} blocked ${v.blocked} on ${v.page}`;
}

/**
 * Fixed-window limits per client key and overall, in memory. Each serverless
 * instance keeps its own; that bounds noise, it is not a security boundary.
 */
export function makeLimiter({ perClient = 20, overall = 300, windowMs = 60_000, now = () => Date.now() } = {}) {
  let windowStart = now();
  let total = 0;
  const perKey = new Map<string, number>();
  return {
    allow(clientKey: string): boolean {
      const t = now();
      if (t - windowStart >= windowMs) {
        windowStart = t;
        total = 0;
        perKey.clear();
      }
      if (total >= overall) return false;
      const used = perKey.get(clientKey) ?? 0;
      if (used >= perClient) return false;
      if (perKey.size >= 5_000 && !perKey.has(clientKey)) return false;
      perKey.set(clientKey, used + 1);
      total += 1;
      return true;
    },
  };
}

/** True the first time a summary is seen in each window, so Sentry gets one event per distinct violation. */
export function makeDeduper({ windowMs = 3_600_000, maxKeys = 2_000, now = () => Date.now() } = {}) {
  const seen = new Map<string, number>();
  return {
    first(key: string): boolean {
      const t = now();
      const at = seen.get(key);
      if (at !== undefined && t - at < windowMs) return false;
      if (seen.size >= maxKeys) seen.clear();
      seen.set(key, t);
      return true;
    },
  };
}

/** Read at most maxBytes of a body, then stop reading. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

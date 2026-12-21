/**
 * Receives violation reports for the report-only CSP (middleware.ts).
 *
 * Always answers 204 with no body, whatever arrives: nothing from a report is
 * ever echoed, and a caller learns nothing from the response. Only the
 * report content types are read, at most 8 KB, rate-limited per client and
 * overall. Each violation is reduced to directive, blocked origin and page
 * area (lib/cspReport.ts), logged, and sent to Sentry once per distinct
 * violation per hour per instance, tagged alert=csp_report_only.
 */

import * as Sentry from '@sentry/nextjs';
import { clientIpKey } from '../../../lib/clientIp.ts';
import { MAX_BODY_BYTES, acceptedType, makeDeduper, makeLimiter, parseViolations, readCapped, summarize } from '../../../lib/cspReport.ts';

export const dynamic = 'force-dynamic';

const limiter = makeLimiter();
const deduper = makeDeduper();

function noContent(): Response {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: Request): Promise<Response> {
  try {
    if (!acceptedType(request.headers.get('content-type'))) return noContent();
    const declared = Number(request.headers.get('content-length') || 0);
    if (declared > MAX_BODY_BYTES) return noContent();
    if (!limiter.allow(clientIpKey(request.headers))) return noContent();

    const text = await readCapped(request.body, MAX_BODY_BYTES);
    if (!text) return noContent();

    let reported = false;
    for (const violation of parseViolations(text)) {
      const line = summarize(violation);
      if (!deduper.first(line)) continue;
      console.warn(`[csp] ${line}`);
      Sentry.captureMessage(line, {
        level: 'warning',
        tags: { alert: 'csp_report_only', directive: violation.directive },
        fingerprint: ['csp_report_only', line],
      });
      reported = true;
    }
    if (reported) await Sentry.flush(1000).catch(() => false);
  } catch {
    // A malformed report is not an error worth reporting.
  }
  return noContent();
}

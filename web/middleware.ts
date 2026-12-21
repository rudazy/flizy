/**
 * Per-request CSP nonce (phase 1: report-only).
 *
 * Every page request gets a fresh random nonce and a
 * Content-Security-Policy-Report-Only header carrying the nonce-based policy
 * (lib/contentSecurityPolicy.mjs). The enforced Content-Security-Policy from
 * next.config.mjs is not touched: browsers apply it as before, and only report
 * what the stricter policy would have blocked (app/api/csp-report).
 *
 * Next.js applies the nonce to its own inline scripts by reading it from the
 * request's CSP header: Content-Security-Policy first, then the report-only
 * one, which is where it is passed here. Any CSP header the client sent is
 * removed first, so a request cannot choose the nonce. The layouts read the
 * same value from x-nonce for the inline scripts they render.
 *
 * Phase 2 (docs/OPERATIONS.md) sends this policy as the enforced header.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { privyDoorRequested, reportOnlyContentSecurityPolicy } from './lib/contentSecurityPolicy.mjs';

/** Base64 of 16 random bytes from the platform CSPRNG. */
function freshNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function middleware(request: NextRequest) {
  const nonce = freshNonce();
  const policy = reportOnlyContentSecurityPolicy({
    nonce,
    dev: process.env.NODE_ENV !== 'production',
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN || '',
    privy: privyDoorRequested(process.env.NEXT_PUBLIC_PRIVY_APP_ID),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete('content-security-policy');
  requestHeaders.set('content-security-policy-report-only', policy);
  requestHeaders.set('x-nonce', nonce);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy-Report-Only', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not the API, Next's static assets, or any file with an
      // extension (icons, images, sw.js, robots.txt, sitemap.xml, openapi.json).
      source: '/((?!api/|_next/static|_next/image|.*\\.[A-Za-z0-9]+$).*)',
      // Prefetches carry no HTML that runs; skipping them saves an invocation.
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};

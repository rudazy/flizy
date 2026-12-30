/**
 * The door every /api/onramp/* handler goes through first.
 *
 * While FIAT_ONRAMP_MODULE is off, a request gets a bare 404 before anything
 * is read: no body, no headers, no session, no database, no provider. A
 * webhook included. Each handler under app/api/onramp/ must return
 * onrampClosed() before it does anything else (test/onrampDormant.test.js).
 */

// Explicit extension: this module is also loaded straight by node --test.
import { onrampConfig } from './config.ts';

/** A 404 like any unknown path: no body, nothing cached. */
export function onrampNotFound(): Response {
  return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
}

/** The 404 to return while the module is off, or null when it is on. */
export function onrampClosed(env: Record<string, string | undefined> = process.env): Response | null {
  return onrampConfig(env).moduleEnabled ? null : onrampNotFound();
}

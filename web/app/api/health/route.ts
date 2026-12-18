/**
 * Liveness for an external uptime checker: 200 with {"ok":true} whenever the
 * site can serve a request.
 *
 * Deliberately says nothing else. No database call, so a checker hitting it
 * every minute costs nothing and cannot be used to load the database; no
 * version, environment, build or error detail, so it tells a caller nothing
 * about the deployment. The schema check at /api/health/schema is the deeper,
 * database-backed check.
 *
 * Plain Response rather than NextResponse: nothing here needs Next's helpers.
 */

export const dynamic = 'force-dynamic';

const HEADERS = { 'cache-control': 'no-store' };

export function GET(): Response {
  return Response.json({ ok: true }, { status: 200, headers: HEADERS });
}

export function HEAD(): Response {
  return new Response(null, { status: 200, headers: HEADERS });
}

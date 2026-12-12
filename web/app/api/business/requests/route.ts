/**
 * The signed-in business's order requests (web/lib/merchantRequests.ts).
 *   GET   the latest requests, newest first
 *   POST  { amount, reference?, description?, expiresInHours? } makes one, in tUSD
 * Only the session's own account, only while Business is on, from the site.
 * Made here, never with an API key, and capped per account.
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { getSupabase } from '../../../../lib/supabase';
import { rejectIfCrossOrigin } from '../../../../lib/requestOrigin.ts';
import { apiErrorBody, apiErrorBodyAllowingClientError } from '../../../../lib/apiError';
import { takeAccountAttempt } from '../../../../lib/callerLimit.ts';
import { RequestRefused, createRequest, listRequests, parseNewRequest } from '../../../../lib/merchantRequests.ts';
import { receiverForNewCheckout } from '../../../../lib/checkoutQuote.ts';

function refused(err: RequestRefused) {
  const status = err.code === 'not_business' || err.code === 'not_pending' ? 409 : err.code === 'unavailable' || err.code === 'no_wallet' ? 503 : 400;
  return NextResponse.json({ ...apiErrorBodyAllowingClientError('business requests', err), code: err.code }, { status });
}

export async function GET() {
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const requests = await listRequests(getSupabase(), accountId);
    return NextResponse.json({ requests }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof RequestRefused) return refused(err);
    return NextResponse.json(apiErrorBody('GET /api/business/requests', err), { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = rejectIfCrossOrigin(req);
  if (denied) return denied;
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Send the request to make.' }, { status: 400 });
    }
    const parsed = parseNewRequest(body as Record<string, unknown>);
    const db = getSupabase();
    if (!(await takeAccountAttempt(db, accountId, 'requests'))) {
      return NextResponse.json({ error: 'That is too many requests for now. Try again in a while.', code: 'limited' }, { status: 429 });
    }
    // A signing key that is set but wrong refuses every request, as it does every API checkout.
    let receiver: string | null;
    try {
      receiver = receiverForNewCheckout();
    } catch {
      return NextResponse.json({ error: 'Requests are not available right now.', code: 'unavailable' }, { status: 503 });
    }
    const request = await createRequest(db, accountId, parsed, receiver);
    return NextResponse.json({ request }, { status: 201 });
  } catch (err) {
    if (err instanceof RequestRefused) return refused(err);
    return NextResponse.json(apiErrorBody('POST /api/business/requests', err), { status: 500 });
  }
}

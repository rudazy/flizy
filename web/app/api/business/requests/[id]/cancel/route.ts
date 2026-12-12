/**
 * POST /api/business/requests/{id}/cancel: the signed-in business cancels one
 * of its own pending requests (open, nothing paid). Anything else is refused,
 * and a payment that lands first wins (web/lib/merchantRequests.ts).
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../../../lib/cookies';
import { getSupabase } from '../../../../../../lib/supabase';
import { rejectIfCrossOrigin } from '../../../../../../lib/requestOrigin.ts';
import { apiErrorBody, apiErrorBodyAllowingClientError } from '../../../../../../lib/apiError';
import { RequestRefused, cancelRequest } from '../../../../../../lib/merchantRequests.ts';

type Props = { params: Promise<{ id: string }> };

export async function POST(req: Request, props: Props) {
  const denied = rejectIfCrossOrigin(req);
  if (denied) return denied;
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const { id } = await props.params;
    const request = await cancelRequest(getSupabase(), accountId, String(id || ''));
    return NextResponse.json({ request });
  } catch (err) {
    if (err instanceof RequestRefused) {
      const status = err.code === 'not_found' ? 404 : err.code === 'not_business' || err.code === 'not_pending' ? 409 : 400;
      return NextResponse.json({ ...apiErrorBodyAllowingClientError('business requests', err), code: err.code }, { status });
    }
    return NextResponse.json(apiErrorBody('POST /api/business/requests/cancel', err), { status: 500 });
  }
}

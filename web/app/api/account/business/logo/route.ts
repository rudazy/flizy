/**
 * The signed-in business's logo (web/lib/businessProfile.ts).
 * POST stores a new one (multipart, field "file"); DELETE removes it. Only the
 * session's own account, only while it is a business, within the business
 * write cap (web/lib/callerLimit.ts).
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../../lib/cookies';
import { getSupabase } from '../../../../../lib/supabase';
import { rejectIfCrossOrigin } from '../../../../../lib/requestOrigin.ts';
import { apiErrorBody } from '../../../../../lib/apiError';
import { LOGO_MAX_BYTES, removeLogo, uploadLogo } from '../../../../../lib/businessProfile.ts';
import { takeAccountAttempt } from '../../../../../lib/callerLimit.ts';

const LIMITED = { error: 'That is too many changes. Try again in a while.' };

export async function POST(req: Request) {
  const denied = rejectIfCrossOrigin(req);
  if (denied) return denied;
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const form = await req.formData().catch(() => null);
    const file = form?.get('file');
    if (file instanceof File && file.size > LOGO_MAX_BYTES) {
      return NextResponse.json({ error: 'That image is too large.' }, { status: 400 });
    }
    const supabase = getSupabase();
    if (!(await takeAccountAttempt(supabase, accountId, 'business'))) return NextResponse.json(LIMITED, { status: 429 });
    const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : null;
    const result = await uploadLogo({ supabase }, accountId, bytes);
    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    return NextResponse.json(apiErrorBody('POST /api/account/business/logo', err), { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const denied = rejectIfCrossOrigin(req);
  if (denied) return denied;
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const supabase = getSupabase();
    if (!(await takeAccountAttempt(supabase, accountId, 'business'))) return NextResponse.json(LIMITED, { status: 429 });
    const result = await removeLogo({ supabase }, accountId);
    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    return NextResponse.json(apiErrorBody('DELETE /api/account/business/logo', err), { status: 500 });
  }
}

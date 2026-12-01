/**
 * Create this account's Flizy Pay API platform. Takes the account password,
 * like every Developers change, and acceptance of the Terms of service. Open to
 * any account with a verified email and a Flizy wallet (lib/apiEligibility.ts);
 * one platform per account.
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { getSupabase } from '../../../../lib/supabase';
import { requirePassword } from '../../../../lib/passwordGate.ts';
import { rejectIfCrossOrigin } from '../../../../lib/requestOrigin.ts';
import { apiErrorBody } from '../../../../lib/apiError';
import { createPlatform, KeyRequestError } from '../../../../lib/apiPlatforms.ts';
import { platformEligibility } from '../../../../lib/apiEligibility.ts';

const ROUTE = 'POST /api/developers/platform';

export async function POST(req: Request) {
  try {
    const denied = rejectIfCrossOrigin(req);
    if (denied) return denied;
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const db = getSupabase();
    const auth = await requirePassword(db, accountId, String(body.password || ''), 'create an API platform');
    if (!auth.ok) return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });

    const eligible = await platformEligibility(db, accountId);
    if (!eligible.ok) return NextResponse.json({ error: eligible.message, code: eligible.needs }, { status: 403 });

    await createPlatform(db, { id: accountId, wallet: eligible.wallet }, { name: String(body.name || ''), acceptTerms: body.acceptTerms === true });
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof KeyRequestError) return NextResponse.json({ error: err.message }, { status: 400 });
    return NextResponse.json(apiErrorBody(ROUTE, err), { status: 500 });
  }
}

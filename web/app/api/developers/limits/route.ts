/**
 * Set or remove one asset's payout limits for this account's platform: the
 * most one payout may move and the most a rolling day may move. The owner
 * chooses them; Flizy sets no ceiling. Takes the account password. A new daily
 * amount binds on chain once the owner signs the allowance again.
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { getSupabase } from '../../../../lib/supabase';
import { requirePassword } from '../../../../lib/passwordGate.ts';
import { rejectIfCrossOrigin } from '../../../../lib/requestOrigin.ts';
import { apiErrorBody } from '../../../../lib/apiError';
import { KeyRequestError, limitUnits, platformForAccount, removeLimit, setLimit } from '../../../../lib/apiPlatforms.ts';
import { PAYOUT_ASSETS, type PayoutSymbol } from '../../../../lib/apiPayouts.ts';

const ROUTE = 'POST /api/developers/limits';

export async function POST(req: Request) {
  try {
    const denied = rejectIfCrossOrigin(req);
    if (denied) return denied;
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const db = getSupabase();
    const auth = await requirePassword(db, accountId, String(body.password || ''), 'change your payout limits');
    if (!auth.ok) return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });

    const platform = await platformForAccount(db, accountId);
    if (!platform) return NextResponse.json({ error: 'Create your platform first.' }, { status: 404 });
    if (!platform.enabled) return NextResponse.json({ error: 'This platform is paused by Flizy.' }, { status: 403 });

    const symbol = String(body.asset || '').trim().toUpperCase();
    if (!Object.hasOwn(PAYOUT_ASSETS, symbol)) return NextResponse.json({ error: 'Choose ETH, FLZ or tUSD.' }, { status: 400 });
    const asset = symbol as PayoutSymbol;

    if (body.remove === true) {
      await removeLimit(db, platform, asset);
      return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const maxPayout = limitUnits(asset, body.maxPayout);
    const dailyMax = limitUnits(asset, body.dailyMax);
    const decimals = String(PAYOUT_ASSETS[asset].decimals);
    if (maxPayout == null || dailyMax == null) {
      return NextResponse.json({ error: `Enter amounts above 0, with up to ${decimals} decimal places.` }, { status: 400 });
    }
    await setLimit(db, platform, { symbol: asset, maxPayout, dailyMax });
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof KeyRequestError) return NextResponse.json({ error: err.message }, { status: 400 });
    return NextResponse.json(apiErrorBody(ROUTE, err), { status: 500 });
  }
}

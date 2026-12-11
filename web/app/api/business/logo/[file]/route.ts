/**
 * GET /api/business/logo/{file}: a business logo, for anyone (customers see it
 * on request pages). Served only while {file} is the current logo of an
 * account that is a business now; anything else is 404
 * (web/lib/businessProfile.ts readLogo). The name is random, so it reveals no
 * account. Capped per caller like the other public reads.
 */

import { NextResponse } from 'next/server';
import { getSupabase } from '../../../../../lib/supabase';
import { apiErrorBody } from '../../../../../lib/apiError';
import { readLogo } from '../../../../../lib/businessProfile.ts';
import { CALLER_LIMITED, takeCallerAttempt } from '../../../../../lib/callerLimit.ts';

type Props = { params: Promise<{ file: string }> };

export async function GET(req: Request, props: Props) {
  try {
    const { file } = await props.params;
    const supabase = getSupabase();
    if (!(await takeCallerAttempt(supabase, req.headers, 'read'))) return NextResponse.json(CALLER_LIMITED, { status: 429 });
    const result = await readLogo(supabase, String(file || ''));
    if (result.status !== 200) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return new NextResponse(new Uint8Array(result.bytes), {
      status: 200,
      headers: {
        'Content-Type': result.contentType,
        // A new logo gets a new name, so a cached one is never stale for long.
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      },
    });
  } catch (err) {
    return NextResponse.json(apiErrorBody('GET /api/business/logo', err), { status: 500 });
  }
}

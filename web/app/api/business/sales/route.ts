/**
 * GET /api/business/sales?days=7|30|90&filter=all|paid|pending: the signed-in
 * business's sales overview (web/lib/merchantSales.ts), with its pricing right
 * now (web/lib/merchantPricing.ts). Its own requests only.
 * A window or filter outside the lists is refused rather than guessed.
 */

import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { getSupabase } from '../../../../lib/supabase';
import { apiErrorBody, apiErrorBodyAllowingClientError } from '../../../../lib/apiError';
import { RequestRefused, merchantPlatform } from '../../../../lib/merchantRequests.ts';
import { SALES_FILTERS, SALES_WINDOWS, salesOverview, type SalesFilter, type SalesWindow } from '../../../../lib/merchantSales.ts';
import { pricingStatus } from '../../../../lib/merchantPricing.ts';

export async function GET(req: Request) {
  try {
    const accountId = await getAccountIdFromCookie();
    if (!accountId) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
    const url = new URL(req.url);
    const days = Number(url.searchParams.get('days') ?? 30);
    const filter = String(url.searchParams.get('filter') ?? 'all');
    if (!(SALES_WINDOWS as readonly number[]).includes(days) || !(SALES_FILTERS as readonly string[]).includes(filter)) {
      return NextResponse.json({ error: 'Choose 7, 30 or 90 days, and all, paid or pending.' }, { status: 400 });
    }
    const db = getSupabase();
    const overview = await salesOverview(db, accountId, { days: days as SalesWindow, filter: filter as SalesFilter });
    // What the next request will cost: the pilot, this month's free volume, or the fee.
    const platform = await merchantPlatform(db, accountId, { create: false });
    const pricing = await pricingStatus(db, accountId, platform ? platform.id : null);
    return NextResponse.json({ ...overview, pricing }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof RequestRefused) {
      return NextResponse.json({ ...apiErrorBodyAllowingClientError('GET /api/business/sales', err), code: err.code }, { status: 409 });
    }
    return NextResponse.json(apiErrorBody('GET /api/business/sales', err), { status: 500 });
  }
}

/**
 * POST /api/checkout/{id}/quote: the signed quote a wallet pays a checkout
 * with, through FlizyCheckoutReceiver (web/lib/checkoutQuote.ts).
 *
 * No session: the payer is not a Flizy user. The quote is for what the
 * checkout still lacks, read here, never a number from the browser, with
 * Flizy's fee out of it, and lasts QUOTE_TTL_SECONDS. A quote moves nothing by
 * itself and only ever pays this checkout's platform, so handing one out is
 * safe; the call is still same-origin only and capped per caller per hour,
 * like the payment report it comes before.
 */

import { NextResponse } from 'next/server';
import { ethers } from 'ethers';
import { getSupabase } from '../../../../../lib/supabase';
import { rejectIfCrossOrigin } from '../../../../../lib/requestOrigin.ts';
import { apiErrorBody } from '../../../../../lib/apiError';
import { clientIpKey } from '../../../../../lib/clientIp';
import { getDexAddresses, getWebChain } from '../../../../../lib/dexServer';
import { takeExternalAttempt } from '../../../../../lib/externalPay.ts';
import { loadCheckout } from '../../../../../lib/checkout.ts';
import { checkoutFeeUnits, quoteSigner, signCheckoutQuote } from '../../../../../lib/checkoutQuote.ts';
import { CHECKOUT_RECEIVER } from '../../../../../lib/checkoutReceiver.ts';
import { PAYOUT_ASSETS, plainAmount } from '../../../../../lib/apiPayouts.ts';

const ROUTE = 'POST /api/checkout/[id]/quote';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const denied = rejectIfCrossOrigin(req);
    if (denied) return denied;
    const db = getSupabase();
    if (!(await takeExternalAttempt(db, clientIpKey(req.headers)))) {
      return NextResponse.json({ error: 'Too many checks from here. Try again in a while.' }, { status: 429 });
    }
    const { id } = await params;
    if (!UUID.test(String(id || ''))) return NextResponse.json({ error: 'Checkout not found.' }, { status: 404 });
    const view = await loadCheckout(db, id);
    if (!view) return NextResponse.json({ error: 'Checkout not found.' }, { status: 404 });
    if (view.state !== 'accepted' || Date.parse(view.expiresAt) <= Date.now() || !view.platformEnabled) {
      return NextResponse.json({ error: 'This checkout is no longer open.' }, { status: 409 });
    }
    // A checkout from before FlizyCheckoutReceiver is paid without a quote.
    if (view.receiver !== CHECKOUT_RECEIVER.toLowerCase()) return NextResponse.json({ error: 'This checkout takes no quote.' }, { status: 409 });
    const due = view.amountUnits - view.receivedUnits;
    if (due <= 0n) return NextResponse.json({ error: 'This checkout is already paid.' }, { status: 409 });

    const signer = quoteSigner();
    if (!signer) return NextResponse.json({ error: 'Checkout payments are unavailable right now. Try again later.' }, { status: 503 });
    const chain = getWebChain();
    const provider = new ethers.JsonRpcProvider(chain.rpcUrl, chain.chainId, { staticNetwork: true });
    const d = getDexAddresses();
    const fee = await checkoutFeeUnits({ provider, asset: view.asset, amountUnits: due, flzPool: { flz: d.flz, pair: d.pair }, fixedBps: view.fixedFeeBps });
    const signed = await signCheckoutQuote({ signer, invoiceId: view.invoiceId, payee: view.payee, token: view.token, amount: due, fee });
    const decimals = PAYOUT_ASSETS[view.asset].decimals;
    return NextResponse.json(
      { ...signed, amount: plainAmount(due, decimals), fee: plainAmount(fee, decimals), assetLabel: view.assetLabel },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return NextResponse.json(apiErrorBody(ROUTE, err), { status: 500 });
  }
}

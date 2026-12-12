import type { Metadata } from 'next';
import { getSupabase } from '../../../../lib/supabase';
import { pageMetadata } from '../../../../lib/seo';
import { localTitle } from '../../../../lib/i18n/server';
import { requestByToken } from '../../../../lib/merchantRequests.ts';
import { publicBusiness } from '../../../../lib/businessProfile.ts';
import { PAYMENT_RECEIVER_CHAIN } from '../../../../lib/paymentReceiver.ts';
import { MerchantRequestView } from '../../../../components/MerchantRequestView';
import { getAccountIdFromCookie } from '../../../../lib/cookies';

/**
 * /pay/o/{token}: a merchant's payment request (web/lib/merchantRequests.ts),
 * found by its 128-bit share token only. Shows only what paying needs: the
 * business, the amount, the order reference and description, the status and
 * the deadline. Never the merchant's contact, wallet address or anything about
 * other customers. Never indexed.
 */

type Props = { params: Promise<{ token: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Pay on Flizy',
    tabTitle: await localTitle('title.pay'),
    description: 'A payment request on Flizy. Open to review and pay.',
    path: '/pay',
    noindex: true,
  });
}

export default async function MerchantRequestPage(props: Props) {
  const { token } = await props.params;
  const db = getSupabase();
  const request = await requestByToken(db, String(token || '')).catch(() => null);
  const business = request ? await publicBusiness(db, request.platformAccountId).catch(() => null) : null;
  // Who is looking: signed out, the business itself, or a customer who can pay here.
  const viewer = request ? await getAccountIdFromCookie().catch(() => null) : null;
  return (
    <MerchantRequestView
      request={
        request
          ? {
              status: request.status,
              amount: request.amount,
              received: request.received,
              assetLabel: request.assetLabel,
              reference: request.reference,
              description: request.description,
              expiresAt: request.expiresAt,
              checkoutId: request.checkoutId,
            }
          : null
      }
      business={business}
      network={PAYMENT_RECEIVER_CHAIN.name}
      viewer={!viewer ? 'signed_out' : request && viewer === request.platformAccountId ? 'owner' : 'customer'}
      token={String(token || '')}
    />
  );
}

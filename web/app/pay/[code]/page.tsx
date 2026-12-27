import type { Metadata } from 'next';
import { getSupabase } from '../../../lib/supabase';
import { resolvePayRef } from '../../../lib/payCode.ts';
import { decodeRouteParam } from '../../../lib/routeParam.ts';
import { pageMetadata } from '../../../lib/seo';
import { localTitle } from '../../../lib/i18n/server';
import { PayLanding } from '../../../components/PayLanding';
import { PayNotFound } from '../../../components/PayNotFound';
import { ExternalWalletProvider } from '../../../components/ExternalWalletProvider';
import { parsePayPreset } from '../../../lib/payLink.ts';
import { symbolLabel } from '../../../lib/listedTokens';
import { publicBusiness } from '../../../lib/businessProfile.ts';

type Props = { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  // A link with an amount says so in its chat preview. The note is left out:
  // it is anyone's text, and a preview card reads as Flizy speaking.
  const preset = parsePayPreset(searchParams);
  return pageMetadata({
    title: 'Pay on Flizy',
    tabTitle: await localTitle('title.pay'),
    description: preset.amount
      ? `A request for ${preset.amount} ${symbolLabel(preset.asset)} on Flizy. Open to review and pay.`
      : 'Pay a Flizy account by name. Scan the QR or open this link.',
    path: `/pay/${params.code || ''}`,
    noindex: true,
  });
}

export default async function PayCodePage(props: Props) {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const raw = decodeRouteParam(params.code);
  let found: Awaited<ReturnType<typeof resolvePayRef>> = null;
  try {
    found = await resolvePayRef(getSupabase(), raw);
  } catch {
    found = null;
  }

  if (!found) return <PayNotFound by="name" />;

  // Outside-wallet pay is offered only where the owner turned it on.
  // A business shows its name and logo; anything that fails to read shows the account as before.
  const business = await publicBusiness(getSupabase(), found.accountId).catch(() => null);
  let outsidePay = false;
  try {
    const { data } = await getSupabase().from('accounts').select('accept_outside_pay').eq('id', found.accountId).maybeSingle();
    outsidePay = data?.accept_outside_pay === true;
  } catch {
    outsidePay = false;
  }

  return (
    <ExternalWalletProvider eager>
    <PayLanding
      refSlug={found.username || found.code || raw}
      username={found.username}
      displayName={found.displayName}
      preset={parsePayPreset(searchParams)}
      outsidePay={outsidePay}
      business={business}
    />
    </ExternalWalletProvider>
  );
}

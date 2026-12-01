import type { Metadata } from 'next';
import { pageMetadata } from '../../../lib/seo';
import { localTitle } from '../../../lib/i18n/server';
import { ethUsd } from '../../../lib/ethUsd.ts';
import { ApprovePayment } from '../../../components/ApprovePayment';

/**
 * /approve/{token}: approve one chat payment over the daily passkey limit.
 *
 * The token only finds the approval. What it pays, and to whom, is read from
 * the server for the signed-in account (ApprovePayment), never from the URL.
 * Never indexed.
 */

type Props = { params: Promise<{ token: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Approve a payment on Flizy',
    tabTitle: await localTitle('title.approvePayment'),
    description: 'Approve one payment with your passkey.',
    path: '/approve',
    noindex: true,
  });
}

export default async function ApprovePage({ params: paramsIn }: Props) {
  const params = await paramsIn;
  // Live mainnet ETH rate for the dollar line under the amount. Omitted when the rate is down.
  const usdPerEth = await ethUsd().catch(() => null);
  return <ApprovePayment token={params.token} usdPerEth={usdPerEth} />;
}

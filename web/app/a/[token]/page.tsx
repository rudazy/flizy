import type { Metadata } from 'next';
import { ApprovalForm } from './ApprovalForm';
import { localTitle } from '../../../lib/i18n/server';

/**
 * The page a chat approval link opens (lib/chatApprovals.js). The PIN for a
 * chat unlock, a payment that needs it, or an unlink is typed here and never
 * in the chat.
 *
 * The title is generic and nothing about the request is in the metadata, so a
 * link preview shows nothing about the payment. Not indexed.
 */
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: await localTitle('title.approve'),
    robots: { index: false, follow: false },
  };
}

export default async function ApprovalPage({ params: paramsIn }: { params: Promise<{ token: string }> }) {
  const params = await paramsIn;
  return <ApprovalForm token={params.token} />;
}

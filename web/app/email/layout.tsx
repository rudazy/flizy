import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { pageMetadata } from '../../lib/seo';
import { localTitle } from '../../lib/i18n/server';

/** The stop link carries a claim token: never indexed, like /claim. */
export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Stop emails | Flizy',
    tabTitle: await localTitle('title.email'),
    description: 'Stop Flizy payment emails to this address.',
    path: '/email/stop',
    noindex: true,
  });
}

export default function EmailLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { pageMetadata } from '../../lib/seo';
import { localTitle } from '../../lib/i18n/server';

/**
 * Claim URLs carry a one-time token. They stay disallowed in robots.txt so the
 * token is never crawled; this noindex is the second layer for anywhere a link
 * leaks (chat previews, pasted URLs).
 */
export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Claim | Flizy',
    tabTitle: await localTitle('title.claim'),
    description: 'Claim funds someone reserved for you on Flizy.',
    path: '/claim',
    noindex: true,
  });
}

export default function ClaimLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

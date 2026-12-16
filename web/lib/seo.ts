/**
 * Per-page metadata builder.
 *
 * Next merges metadata shallowly: a page that declares `openGraph` replaces the
 * parent object outright rather than merging field by field. Building the whole
 * object here keeps every page's card complete (image, siteName, type) instead of
 * silently dropping the inherited fields.
 */

import type { Metadata } from 'next';

/**
 * The link-preview image. Declared dimensions must match the real file:
 * public/og-flizy.jpg is 1200x630, the size the big link cards use, and kept
 * well under 300 KB, above which WhatsApp tends to skip the preview. A new file
 * name when the image changes makes the platforms fetch it again instead of
 * showing their cached copy. public/og.jpg holds the same picture for anything
 * still asking for the old address.
 */
export const OG_IMAGE = {
  url: '/og-flizy.jpg',
  width: 1200,
  height: 630,
  alt: 'Flizy: payments through the apps you already use, on WhatsApp, Telegram, Discord and the web',
} as const;

type PageMetaInput = {
  /** Full title, used verbatim. Include the brand yourself — the parent template is bypassed. */
  title: string;
  /**
   * The browser tab's title, when it differs from `title`: the same title in
   * the visitor's language (lib/i18n/server.ts localTitle). The link preview
   * keeps `title`, so a shared link reads the same for everyone.
   */
  tabTitle?: string;
  description: string;
  /** Root-relative path, e.g. '/signup'. Resolved against metadataBase. */
  path: string;
  /** Private app surfaces: keep them out of the index but let link equity flow. */
  noindex?: boolean;
};

export function pageMetadata({
  title,
  tabTitle,
  description,
  path,
  noindex = false,
}: PageMetaInput): Metadata {
  return {
    // Absolute so the '%s | Flizy' template does not double the brand name.
    title: { absolute: tabTitle ?? title },
    description,
    alternates: { canonical: path },
    robots: noindex ? { index: false, follow: true } : { index: true, follow: true },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      siteName: 'Flizy',
      url: path,
      title,
      description,
      images: [OG_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      site: '@Flizyapp',
      creator: '@Flizyapp',
      title,
      description,
      images: [OG_IMAGE.url],
    },
  };
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DevDocArticle } from '../../../components/DevDocArticle';
import { DocBlocks } from '../../../components/DevDocs';
import { DOCS_PAGES, docsPage } from '../../../lib/devDocsContent';
import { pageMetadata } from '../../../lib/seo';

/**
 * Every Flizy Pay API docs page but the introduction (/developers) and the
 * reference (/developers/reference), built once from docs-site/. Any other
 * path is a 404.
 */

type Props = { params: Promise<{ slug: string[] }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS_PAGES.filter((p) => p.slug !== 'introduction').map((p) => ({ slug: p.slug.split('/') }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = docsPage(slug.join('/'));
  if (!page) return {};
  return pageMetadata({ title: `${page.title} | Flizy Pay API`, description: page.description, path: page.path });
}

export default async function DevelopersDocPage({ params }: Props) {
  const { slug } = await params;
  const page = docsPage(slug.join('/'));
  if (!page || page.slug === 'introduction') notFound();
  return (
    <DevDocArticle title={page.title} description={page.description} path={page.path}>
      <DocBlocks blocks={page.blocks} />
    </DevDocArticle>
  );
}

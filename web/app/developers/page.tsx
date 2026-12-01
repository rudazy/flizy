import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DevDocArticle } from '../../components/DevDocArticle';
import { DocBlocks } from '../../components/DevDocs';
import { docsPage } from '../../lib/devDocsContent';
import { pageMetadata } from '../../lib/seo';

/** The Flizy Pay API docs home: docs-site/introduction.mdx. */

export function generateMetadata(): Metadata {
  const page = docsPage('introduction');
  return pageMetadata({ title: 'Flizy Pay API | Developers', description: page?.description ?? '', path: '/developers' });
}

export default function DevelopersPage() {
  const page = docsPage('introduction');
  if (!page) notFound();
  return (
    <DevDocArticle title="Flizy Pay API" description={page.description} path={page.path}>
      <DocBlocks blocks={page.blocks} />
      <div className="flex flex-wrap gap-3 pt-2">
        <Link href="/dashboard/account?s=developers" className="btn btn-primary">
          Create your platform
        </Link>
        <Link href="/developers/quickstart" className="btn btn-ghost">
          Quickstart
        </Link>
      </div>
    </DevDocArticle>
  );
}

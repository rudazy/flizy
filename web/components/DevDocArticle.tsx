import Link from 'next/link';
import type { ReactNode } from 'react';
import { StructuredData, breadcrumbJsonLd } from './StructuredData';
import { DOCS_NAV } from '../lib/devDocsContent';
import { siteOrigin } from '../lib/siteOrigin';

/** One docs page: breadcrumb, title, the page, then the previous and next pages in the sidebar's order. */
export function DevDocArticle({ title, description, path, children }: { title: string; description: string; path: string; children: ReactNode }) {
  const order = DOCS_NAV.flatMap((g) => g.links).filter((l) => !l.path.endsWith('.json'));
  const at = order.findIndex((l) => l.path === path);
  const prev = at > 0 ? order[at - 1] : null;
  const next = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const crumbs = [
    { name: 'Home', path: '/' },
    { name: 'Developers', path: '/developers' },
    ...(path === '/developers' ? [] : [{ name: title, path }]),
  ];
  return (
    <article className="fade-up space-y-6">
      <StructuredData data={breadcrumbJsonLd(siteOrigin(), crumbs)} />
      <nav className="text-xs text-muted" aria-label="Breadcrumb">
        <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
          {crumbs.map((c, i) => (
            <li key={c.path} className="flex items-center gap-1.5">
              {i > 0 ? (
                <span aria-hidden className="text-border">
                  /
                </span>
              ) : null}
              {i === crumbs.length - 1 ? (
                <span className="text-paper">{c.name}</span>
              ) : (
                <Link href={c.path} className="text-muted no-underline hover:text-lime">
                  {c.name}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <header>
        <p className="m-0 text-xs uppercase tracking-[0.18em] text-gold">Flizy Pay API</p>
        <h1 className="mt-3 font-sans text-3xl tracking-wide text-paper sm:text-4xl">{title}</h1>
        <p className="mt-3 text-base text-muted">{description}</p>
      </header>
      <div className="space-y-5 text-sm leading-relaxed text-muted sm:text-base">{children}</div>
      <nav aria-label="Previous and next" className="flex flex-wrap justify-between gap-3 border-t border-border pt-6">
        {prev ? (
          <Link href={prev.path} className="btn btn-ghost">
            <span aria-hidden>&larr;</span> {prev.title}
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={next.path} className="btn btn-ghost">
            {next.title} <span aria-hidden>&rarr;</span>
          </Link>
        ) : null}
      </nav>
    </article>
  );
}

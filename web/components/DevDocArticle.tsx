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
    <article className="fade-up space-y-8">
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
      <header className="relative overflow-hidden rounded-2xl border border-border bg-[linear-gradient(165deg,#17130c,#0d0c0a)] p-6 sm:p-10">
        <div className="home-arc pointer-events-none absolute -right-40 top-1/2 h-[420px] w-[420px] -translate-y-1/2 rounded-full opacity-70" aria-hidden />
        <p className="relative m-0 text-xs font-semibold uppercase tracking-[0.22em] text-lime">Flizy Pay API</p>
        <h1 className="relative mt-4 font-sans text-3xl font-bold tracking-wide text-paper sm:text-5xl">{title}</h1>
        <p className="relative mt-4 max-w-2xl text-base leading-relaxed text-paper/75">{description}</p>
      </header>
      <div className="space-y-5 text-sm leading-relaxed text-muted sm:text-base">{children}</div>
      <nav aria-label="Previous and next" className="grid gap-3 border-t border-border pt-8 sm:grid-cols-2">
        {prev ? (
          <Link href={prev.path} className="group rounded-xl border border-border bg-surface/70 p-4 no-underline transition-colors hover:border-lime/40">
            <span className="block text-xs uppercase tracking-[0.18em] text-muted">
              <span aria-hidden>&larr;</span> Previous
            </span>
            <span className="mt-1 block font-sans text-base font-semibold text-paper group-hover:text-lime">{prev.title}</span>
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={next.path} className="group rounded-xl border border-border bg-surface/70 p-4 text-right no-underline transition-colors hover:border-lime/40">
            <span className="block text-xs uppercase tracking-[0.18em] text-muted">
              Next <span aria-hidden>&rarr;</span>
            </span>
            <span className="mt-1 block font-sans text-base font-semibold text-paper group-hover:text-lime">{next.title}</span>
          </Link>
        ) : null}
      </nav>
    </article>
  );
}

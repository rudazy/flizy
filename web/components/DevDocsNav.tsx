'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

type Nav = Array<{ group: string; links: Array<{ title: string; path: string }> }>;

/** The docs sidebar: a column beside the page on wide screens, a collapsed list above it on narrow ones. */
export function DevDocsNav({ nav }: { nav: Nav }) {
  const here = usePathname();
  const current = nav.flatMap((g) => g.links).find((l) => l.path === here);
  const list = (
    <div className="space-y-6">
      {nav.map((g) => (
        <div key={g.group}>
          <p className="m-0 mb-2 px-3 font-sans text-[11px] font-semibold uppercase tracking-[0.2em] text-lime">{g.group}</p>
          <ul className="m-0 list-none space-y-0.5 p-0">
            {g.links.map((l) => {
              const active = l.path === here;
              // The OpenAPI document is a file, not a page: a plain link.
              const file = l.path.endsWith('.json');
              const cls = `block rounded-lg border-l-2 py-2 pl-3 pr-2 font-mono text-[13px] no-underline transition-colors ${
                active ? 'border-lime bg-[#2a2210] text-paper' : 'border-transparent text-muted hover:bg-ink/60 hover:text-paper'
              }`;
              return (
                <li key={l.path}>
                  {file ? (
                    <a href={l.path} className={cls}>
                      {l.title}
                    </a>
                  ) : (
                    <Link href={l.path} aria-current={active ? 'page' : undefined} className={cls}>
                      {l.title}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
  return (
    <>
      <details className="rounded-xl border border-border bg-surface/70 lg:hidden">
        <summary className="flex min-h-[48px] cursor-pointer items-center px-4 font-mono text-sm text-paper">{current ? current.title : 'Contents'}</summary>
        <div className="border-t border-border p-3">{list}</div>
      </details>
      <nav aria-label="API docs" className="hidden rounded-xl border border-border bg-surface/70 p-3 lg:block">
        {list}
      </nav>
    </>
  );
}

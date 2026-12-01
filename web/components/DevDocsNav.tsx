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
          <p className="m-0 mb-2 font-sans text-xs uppercase tracking-[0.16em] text-muted">{g.group}</p>
          <ul className="m-0 list-none space-y-0.5 p-0">
            {g.links.map((l) => {
              const active = l.path === here;
              // The OpenAPI document is a file, not a page: a plain link.
              const file = l.path.endsWith('.json');
              const cls = `block border-l-2 py-1.5 pl-3 font-mono text-[13px] no-underline ${active ? 'border-lime text-paper' : 'border-border text-muted hover:text-paper'}`;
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
      <details className="rounded-[8px] border border-border lg:hidden">
        <summary className="flex min-h-[44px] cursor-pointer items-center px-4 font-mono text-sm text-paper">{current ? current.title : 'Contents'}</summary>
        <div className="border-t border-border p-4">{list}</div>
      </details>
      <nav aria-label="API docs" className="hidden lg:block">
        {list}
      </nav>
    </>
  );
}

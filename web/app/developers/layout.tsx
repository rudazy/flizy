import type { ReactNode } from 'react';
import { DevDocsNav } from '../../components/DevDocsNav';
import { DOCS_NAV } from '../../lib/devDocsContent';

/** The Flizy Pay API docs: the sidebar beside every page. English only, like the API. */
export default function DevelopersLayout({ children }: { children: ReactNode }) {
  return (
    <div lang="en" className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-12">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <DevDocsNav nav={DOCS_NAV} />
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

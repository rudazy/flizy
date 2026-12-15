import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Block, Inline } from '../lib/devDocs';
import { DevCodeTabs } from './DevCodeTabs';

/**
 * Renders the docs blocks (web/lib/devDocs.ts) as React elements. Every string
 * goes in as text, so React escapes it: nothing from the docs is ever HTML.
 */

export function DocInline({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.t === 'text') return <span key={i}>{n.text}</span>;
        if (n.t === 'code') {
          return (
            <code key={i} className="rounded-md border border-border bg-[#1a1610] px-1.5 py-0.5 font-mono text-[0.88em] text-[#f2d58a]">
              {n.text}
            </code>
          );
        }
        if (n.t === 'strong') {
          return (
            <strong key={i} className="font-semibold text-paper">
              <DocInline nodes={n.children} />
            </strong>
          );
        }
        return n.external ? (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer" className="text-paper underline decoration-border underline-offset-2 hover:text-lime">
            <DocInline nodes={n.children} />
          </a>
        ) : (
          <Link key={i} href={n.href} className="text-paper underline decoration-border underline-offset-2 hover:text-lime">
            <DocInline nodes={n.children} />
          </Link>
        );
      })}
    </>
  );
}

function CodeBlock({ title, code }: { title: string | null; code: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-[#0f0d0a] shadow-[0_18px_50px_rgba(0,0,0,0.35)]">
      {title ? <p className="m-0 border-b border-border bg-surface px-4 py-2.5 font-mono text-xs text-lime">{title}</p> : null}
      <pre className="m-0 overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed text-paper">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Heading({ level, id, children }: { level: 2 | 3 | 4; id: string; children: ReactNode }) {
  const cls =
    level === 2
      ? 'flex items-center gap-3 border-t border-border pt-8 font-sans text-2xl font-bold tracking-wide text-paper before:h-6 before:w-1 before:shrink-0 before:rounded-full before:bg-lime before:content-[""]'
      : level === 3
        ? 'pt-2 font-sans text-lg font-semibold tracking-wide text-lime'
        : 'font-sans text-sm font-semibold tracking-wide text-paper';
  const Tag = (`h${level}` as 'h2' | 'h3' | 'h4');
  return (
    <Tag id={id} className={`scroll-mt-24 ${cls}`}>
      <a href={`#${id}`} className="text-inherit no-underline">
        {children}
      </a>
    </Tag>
  );
}

export function DocBlocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'heading':
            return (
              <Heading key={i} level={b.level} id={b.id}>
                <DocInline nodes={b.text} />
              </Heading>
            );
          case 'paragraph':
            return (
              <p key={i} className="m-0">
                <DocInline nodes={b.text} />
              </p>
            );
          case 'list': {
            const items = b.items.map((it, j) => (
              <li key={j}>
                <DocInline nodes={it} />
              </li>
            ));
            return b.ordered ? (
              <ol key={i} className="m-0 list-decimal space-y-2 pl-5 marker:font-semibold marker:text-lime">
                {items}
              </ol>
            ) : (
              <ul key={i} className="m-0 list-disc space-y-2 pl-5 marker:text-lime">
                {items}
              </ul>
            );
          }
          case 'table':
            return (
              <div key={i} className="overflow-x-auto rounded-xl border border-border bg-surface/40">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-[#17130c] text-[11px] uppercase tracking-[0.16em] text-lime">
                      {b.head.map((c, j) => (
                        <th key={j} className="px-4 py-3 font-semibold">
                          <DocInline nodes={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-b border-border align-top transition-colors last:border-0 hover:bg-ink/40">
                        {r.map((c, k) => (
                          <td key={k} className={`px-4 py-3 ${k === 0 ? 'text-paper' : 'text-muted'}`}>
                            <DocInline nodes={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'code':
            return <CodeBlock key={i} title={b.title} code={b.code} />;
          case 'codeGroup':
            return <DevCodeTabs key={i} blocks={b.blocks} />;
          case 'states':
            return (
              <div key={i} className="rounded-xl border border-border bg-surface/70 p-5">
                <p className="m-0 mb-4 text-[11px] font-semibold uppercase tracking-[0.18em] text-lime">How a state can move</p>
                <ul className="m-0 grid list-none gap-2 p-0 font-mono text-xs sm:grid-cols-2">
                  {b.transitions.map((tr, j) => (
                    <li key={j} className="rounded-lg border border-border bg-ink/50 px-3 py-2 text-paper">
                      <span className="text-muted">{tr.from}</span> <span aria-hidden>&rarr;</span>
                      <span className="sr-only"> to </span> {tr.to}
                    </li>
                  ))}
                </ul>
              </div>
            );
          case 'cards':
            return (
              <div key={i} className="grid gap-3 sm:grid-cols-2">
                {b.cards.map((c) => (
                  <Link key={c.href} href={c.href} className="group block rounded-xl border border-border bg-surface/70 p-5 no-underline transition-colors hover:border-lime/45">
                    <span className="flex items-center justify-between gap-3 font-sans text-base font-semibold text-paper group-hover:text-lime">
                      {c.title}
                      <span aria-hidden className="text-lime transition-transform group-hover:translate-x-0.5">&rarr;</span>
                    </span>
                    <span className="mt-2 block text-sm text-muted">
                      <DocInline nodes={c.text} />
                    </span>
                  </Link>
                ))}
              </div>
            );
          case 'steps':
            return (
              <ol key={i} className="m-0 list-none space-y-4 p-0">
                {b.steps.map((s, j) => (
                  <li key={j} className="relative space-y-4 rounded-xl border border-border bg-surface/50 p-5 sm:p-6">
                    <h3 id={`step-${j + 1}`} className="flex scroll-mt-24 items-center gap-3 font-sans text-lg font-semibold tracking-wide text-paper">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-lime/35 bg-[#1c160b] font-sans text-sm font-semibold text-lime">
                        {String(j + 1).padStart(2, '0')}
                      </span>
                      {s.title}
                    </h3>
                    <DocBlocks blocks={s.blocks} />
                  </li>
                ))}
              </ol>
            );
        }
      })}
    </>
  );
}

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
            <code key={i} className="rounded-[4px] bg-surface px-1.5 py-0.5 font-mono text-[0.9em] text-paper">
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
    <div className="overflow-hidden rounded-[8px] border border-border bg-surface">
      {title ? <p className="m-0 border-b border-border px-4 py-2 font-mono text-xs text-muted">{title}</p> : null}
      <pre className="m-0 overflow-x-auto p-4 font-mono text-[12.5px] leading-relaxed text-paper">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Heading({ level, id, children }: { level: 2 | 3 | 4; id: string; children: ReactNode }) {
  const cls = level === 2 ? 'pt-4 font-sans text-xl tracking-wide text-paper' : level === 3 ? 'pt-2 font-sans text-base tracking-wide text-lime' : 'font-sans text-sm tracking-wide text-paper';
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
              <ol key={i} className="m-0 list-decimal space-y-2 pl-5">
                {items}
              </ol>
            ) : (
              <ul key={i} className="m-0 list-disc space-y-2 pl-5">
                {items}
              </ul>
            );
          }
          case 'table':
            return (
              <div key={i} className="overflow-x-auto rounded-[8px] border border-border">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-surface text-xs uppercase tracking-wide text-muted">
                      {b.head.map((c, j) => (
                        <th key={j} className="px-3 py-2 font-normal">
                          <DocInline nodes={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-b border-border align-top last:border-0">
                        {r.map((c, k) => (
                          <td key={k} className={`px-3 py-2.5 ${k === 0 ? 'text-paper' : 'text-muted'}`}>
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
              <div key={i} className="rounded-[8px] border border-border p-4">
                <p className="m-0 mb-3 text-xs uppercase tracking-wide text-muted">How a state can move</p>
                <ul className="m-0 grid list-none gap-2 p-0 font-mono text-xs sm:grid-cols-2">
                  {b.transitions.map((tr, j) => (
                    <li key={j} className="text-paper">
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
                  <Link key={c.href} href={c.href} className="card card-hover block p-4 no-underline">
                    <span className="block font-sans text-base text-paper">{c.title}</span>
                    <span className="mt-1 block text-sm text-muted">
                      <DocInline nodes={c.text} />
                    </span>
                  </Link>
                ))}
              </div>
            );
          case 'steps':
            return (
              <ol key={i} className="m-0 list-none space-y-8 p-0">
                {b.steps.map((s, j) => (
                  <li key={j} className="space-y-4 border-l border-border pl-5">
                    <h3 id={`step-${j + 1}`} className="scroll-mt-24 font-sans text-base tracking-wide text-paper">
                      <span className="mr-2 font-mono text-xs text-gold">{j + 1}</span>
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

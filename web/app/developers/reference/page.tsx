import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DevDocArticle } from '../../../components/DevDocArticle';
import { DocInline } from '../../../components/DevDocs';
import { OPENAPI, REFERENCE, SLUGS } from '../../../lib/devDocsContent';
import { operations, parseInline, schemas, slugify } from '../../../lib/devDocs';
import { pageMetadata } from '../../../lib/seo';

/**
 * The Flizy Pay API reference, generated from docs-site/openapi.json: every
 * endpoint with its parameters, request body and answers, then every object
 * the API returns. The same document is at /developers/openapi.json.
 */

export function generateMetadata(): Metadata {
  return pageMetadata({ title: `${REFERENCE.title} | Flizy Pay API`, description: REFERENCE.description, path: REFERENCE.path });
}

const SCHEMA_NAMES = new Set(schemas(OPENAPI).map((s) => s.name));
const objectId = (name: string) => `object-${slugify(name)}`;

/** An HTTP method as a badge. */
function Method({ method }: { method: string }) {
  const solid = method.toUpperCase() !== 'GET';
  return (
    <span
      className={`inline-flex min-w-[3.5rem] justify-center rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
        solid ? 'bg-lime text-[#1a140c]' : 'border border-lime/45 text-lime'
      }`}
    >
      {method}
    </span>
  );
}

/** Text from the spec, with its `code` and links. */
function Prose({ text }: { text: string }) {
  return text ? <DocInline nodes={parseInline(text, SLUGS)} /> : null;
}

/** A type, linked to its object when it names one. */
function TypeName({ type }: { type: string }) {
  const parts = type.split(/( or |array of )/);
  return (
    <span className="font-mono text-xs">
      {parts.map((p, i) =>
        SCHEMA_NAMES.has(p) ? (
          <a key={i} href={`#${objectId(p)}`} className="text-paper underline decoration-border underline-offset-2 hover:text-lime">
            {p}
          </a>
        ) : (
          <span key={i} className="text-muted">
            {p}
          </span>
        )
      )}
    </span>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface/40">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border bg-[#17130c] text-[11px] uppercase tracking-[0.16em] text-lime">
            {head.map((h) => (
              <th key={h} className="px-4 py-3 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const cell = 'border-b border-border px-4 py-3 align-top';

export default function ReferencePage() {
  const ops = operations(OPENAPI);
  const objects = schemas(OPENAPI);
  const tags = (OPENAPI.tags || []).map((t) => ({ ...t, ops: ops.filter((o) => o.tag === t.name) })).filter((t) => t.ops.length);
  const base = OPENAPI.servers?.[0]?.url ?? '';

  return (
    <DevDocArticle title={REFERENCE.title} description={REFERENCE.description} path={REFERENCE.path}>
      <p className="m-0">
        Base URL <code className="rounded-md border border-border bg-[#1a1610] px-1.5 py-0.5 font-mono text-[0.88em] text-[#f2d58a]">{base}</code>. Every call
        needs a key in the <code className="rounded-md border border-border bg-[#1a1610] px-1.5 py-0.5 font-mono text-[0.88em] text-[#f2d58a]">Authorization</code>{' '}
        header (<Link href="/developers/authentication" className="text-paper underline decoration-border underline-offset-2 hover:text-lime">Authentication</Link>).
        The OpenAPI document is at{' '}
        <a href="/developers/openapi.json" className="text-paper underline decoration-border underline-offset-2 hover:text-lime">
          /developers/openapi.json
        </a>
        .
      </p>

      <nav aria-label="Endpoints" className="rounded-xl border border-border bg-surface/70 p-4 sm:p-5">
        <ul className="m-0 grid list-none gap-1.5 p-0 font-mono text-xs md:grid-cols-2">
          {ops.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} className="flex items-center gap-3 rounded-lg px-2 py-1.5 no-underline transition-colors hover:bg-ink/60">
                <Method method={o.method} />
                <span className="break-all text-paper">{o.path}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {tags.map((t) => (
        <section key={t.name} className="space-y-10">
          <div>
            <h2 id={slugify(t.name)} className="m-0 flex scroll-mt-24 items-center gap-3 border-t border-border pt-8 font-sans text-2xl font-bold tracking-wide text-paper before:h-6 before:w-1 before:shrink-0 before:rounded-full before:bg-lime before:content-['']">
              {t.name}
            </h2>
            {t.description ? <p className="m-0 mt-2">{t.description}</p> : null}
          </div>
          {t.ops.map((o) => (
            <section key={o.id} id={o.id} className="scroll-mt-24 space-y-4 rounded-xl border border-border bg-surface/50 p-5 sm:p-6">
              <h3 className="m-0 font-sans text-lg font-semibold tracking-wide text-lime">{o.summary}</h3>
              <p className="m-0 flex flex-wrap items-center gap-3 break-all rounded-lg border border-border bg-[#0f0d0a] px-3 py-2 font-mono text-sm">
                <Method method={o.method} />
                <span className="text-paper">{o.path}</span>
              </p>
              <p className="m-0">
                <Prose text={o.description} />
              </p>
              {o.parameters.length ? (
                <Table head={['Parameter', 'In', 'Type', 'About']}>
                  {o.parameters.map((p) => (
                    <tr key={`${p.in}-${p.name}`}>
                      <td className={`${cell} font-mono text-xs text-paper`}>
                        {p.name}
                        {p.required ? <span className="ml-1 text-gold">required</span> : null}
                      </td>
                      <td className={`${cell} text-muted`}>{p.in}</td>
                      <td className={cell}>
                        <TypeName type={p.type} />
                      </td>
                      <td className={`${cell} text-muted`}>
                        <Prose text={p.description} />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : null}
              {o.body ? (
                <div className="space-y-2">
                  <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-lime">
                    Request body {o.body.schema ? <TypeName type={o.body.schema} /> : null}
                  </p>
                  {o.body.example ? (
                    <pre className="m-0 overflow-x-auto rounded-xl border border-border bg-[#0f0d0a] p-5 font-mono text-[12.5px] leading-relaxed text-paper">
                      <code>{JSON.stringify(o.body.example, null, 2)}</code>
                    </pre>
                  ) : null}
                </div>
              ) : null}
              <Table head={['Status', 'Answer', 'Body']}>
                {o.responses.map((r) => (
                  <tr key={r.status}>
                    <td className={`${cell} font-mono text-xs text-paper`}>{r.status}</td>
                    <td className={`${cell} text-muted`}>
                      <Prose text={r.description} />
                    </td>
                    <td className={cell}>{r.schema ? <TypeName type={r.schema} /> : <span className="text-muted">none</span>}</td>
                  </tr>
                ))}
              </Table>
            </section>
          ))}
        </section>
      ))}

      <section className="space-y-8">
        <h2 id="objects" className="m-0 flex scroll-mt-24 items-center gap-3 border-t border-border pt-8 font-sans text-2xl font-bold tracking-wide text-paper before:h-6 before:w-1 before:shrink-0 before:rounded-full before:bg-lime before:content-['']">
          Objects
        </h2>
        {objects.map((s) => (
          <section key={s.name} id={objectId(s.name)} className="scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface/50 p-5 sm:p-6">
            <h3 className="m-0 font-mono text-lg font-semibold text-lime">{s.name}</h3>
            {s.description ? (
              <p className="m-0">
                <Prose text={s.description} />
              </p>
            ) : null}
            {s.enumValues ? (
              <p className="m-0 font-mono text-xs text-paper">One of: {s.enumValues.map((v) => JSON.stringify(v)).join(', ')}</p>
            ) : null}
            {s.properties.length ? (
              <Table head={['Field', 'Type', 'About']}>
                {s.properties.map((p) => (
                  <tr key={p.name}>
                    <td className={`${cell} font-mono text-xs text-paper`}>
                      {p.name}
                      {p.required ? <span className="ml-1 text-gold">required</span> : null}
                    </td>
                    <td className={cell}>
                      <TypeName type={p.type} />
                    </td>
                    <td className={`${cell} text-muted`}>
                      <Prose text={p.description} />
                      {p.values ? <span className="mt-1 block font-mono text-xs text-paper">One of: {p.values.map((v) => JSON.stringify(v)).join(', ')}</span> : null}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : null}
          </section>
        ))}
      </section>
    </DevDocArticle>
  );
}

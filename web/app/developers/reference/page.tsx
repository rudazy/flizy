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
    <div className="overflow-x-auto rounded-[8px] border border-border">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border bg-surface text-xs uppercase tracking-wide text-muted">
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-normal">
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

const cell = 'border-b border-border px-3 py-2.5 align-top';

export default function ReferencePage() {
  const ops = operations(OPENAPI);
  const objects = schemas(OPENAPI);
  const tags = (OPENAPI.tags || []).map((t) => ({ ...t, ops: ops.filter((o) => o.tag === t.name) })).filter((t) => t.ops.length);
  const base = OPENAPI.servers?.[0]?.url ?? '';

  return (
    <DevDocArticle title={REFERENCE.title} description={REFERENCE.description} path={REFERENCE.path}>
      <p className="m-0">
        Base URL <code className="rounded-[4px] bg-surface px-1.5 py-0.5 font-mono text-[0.9em] text-paper">{base}</code>. Every call
        needs a key in the <code className="rounded-[4px] bg-surface px-1.5 py-0.5 font-mono text-[0.9em] text-paper">Authorization</code>{' '}
        header (<Link href="/developers/authentication" className="text-paper underline decoration-border underline-offset-2 hover:text-lime">Authentication</Link>).
        The OpenAPI document is at{' '}
        <a href="/developers/openapi.json" className="text-paper underline decoration-border underline-offset-2 hover:text-lime">
          /developers/openapi.json
        </a>
        .
      </p>

      <nav aria-label="Endpoints" className="rounded-[8px] border border-border p-4">
        <ul className="m-0 list-none space-y-1.5 p-0 font-mono text-xs">
          {ops.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} className="no-underline hover:text-lime">
                <span className="inline-block w-12 text-gold">{o.method}</span>
                <span className="text-paper">{o.path}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {tags.map((t) => (
        <section key={t.name} className="space-y-10">
          <div>
            <h2 id={slugify(t.name)} className="m-0 scroll-mt-24 pt-4 font-sans text-xl tracking-wide text-paper">
              {t.name}
            </h2>
            {t.description ? <p className="m-0 mt-2">{t.description}</p> : null}
          </div>
          {t.ops.map((o) => (
            <section key={o.id} id={o.id} className="scroll-mt-24 space-y-4">
              <h3 className="m-0 font-sans text-base tracking-wide text-lime">{o.summary}</h3>
              <p className="m-0 break-all font-mono text-sm">
                <span className="mr-2 text-gold">{o.method}</span>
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
                  <p className="m-0 text-xs uppercase tracking-wide text-muted">
                    Request body {o.body.schema ? <TypeName type={o.body.schema} /> : null}
                  </p>
                  {o.body.example ? (
                    <pre className="m-0 overflow-x-auto rounded-[8px] border border-border bg-surface p-4 font-mono text-[12.5px] leading-relaxed text-paper">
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
        <h2 id="objects" className="m-0 scroll-mt-24 pt-4 font-sans text-xl tracking-wide text-paper">
          Objects
        </h2>
        {objects.map((s) => (
          <section key={s.name} id={objectId(s.name)} className="scroll-mt-24 space-y-3">
            <h3 className="m-0 font-mono text-base text-lime">{s.name}</h3>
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

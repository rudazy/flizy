'use client';

import { useState } from 'react';

/** Code in several languages, one shown at a time (a docs CodeGroup). */
export function DevCodeTabs({ blocks }: { blocks: Array<{ title: string; code: string }> }) {
  const [open, setOpen] = useState(0);
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-[#0f0d0a] shadow-[0_18px_50px_rgba(0,0,0,0.35)]">
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-border bg-surface px-2 py-1.5">
        {blocks.map((b, i) => (
          <button
            key={b.title}
            type="button"
            role="tab"
            aria-selected={i === open}
            onClick={() => setOpen(i)}
            className={`min-h-[40px] shrink-0 rounded-lg px-3 font-mono text-xs transition-colors ${
              i === open ? 'bg-[#2a2210] text-lime' : 'text-muted hover:text-paper'
            }`}
          >
            {b.title}
          </button>
        ))}
      </div>
      <pre role="tabpanel" className="m-0 overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed text-paper">
        <code>{blocks[open].code}</code>
      </pre>
    </div>
  );
}

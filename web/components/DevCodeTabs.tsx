'use client';

import { useState } from 'react';

/** Code in several languages, one shown at a time (a docs CodeGroup). */
export function DevCodeTabs({ blocks }: { blocks: Array<{ title: string; code: string }> }) {
  const [open, setOpen] = useState(0);
  return (
    <div className="overflow-hidden rounded-[8px] border border-border bg-surface">
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-border px-2">
        {blocks.map((b, i) => (
          <button
            key={b.title}
            type="button"
            role="tab"
            aria-selected={i === open}
            onClick={() => setOpen(i)}
            className={`min-h-[44px] shrink-0 border-b-2 px-3 font-mono text-xs ${i === open ? 'border-lime text-paper' : 'border-transparent text-muted hover:text-paper'}`}
          >
            {b.title}
          </button>
        ))}
      </div>
      <pre role="tabpanel" className="m-0 overflow-x-auto p-4 font-mono text-[12.5px] leading-relaxed text-paper">
        <code>{blocks[open].code}</code>
      </pre>
    </div>
  );
}

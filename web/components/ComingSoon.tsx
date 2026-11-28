'use client';

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { useLocale } from './LocaleProvider';

/**
 * A short "Coming soon" note for buttons whose feature is not built yet
 * (search, notifications, Notify me). The button keeps its place and look;
 * tapping it says so instead of doing nothing. Tabs and chips that open a view
 * show a "Coming soon" panel in that view instead.
 *
 * Returns the function a control calls and the note to render once. The note
 * sits in the middle of the screen and is announced to screen readers.
 * Callers pass `what` already in the reader's language.
 */
export function useComingSoon(): [(what?: string) => void, JSX.Element] {
  const { t } = useLocale();
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback(
    (what?: string) => {
      if (timer.current) clearTimeout(timer.current);
      setMessage(what ? t('common.comingSoonWhat', { what }) : t('common.comingSoon'));
      timer.current = setTimeout(() => setMessage(''), 1800);
    },
    [t]
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const note = (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed inset-0 z-[60] flex items-center justify-center px-4 transition-opacity duration-200 ${
        message ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {message ? (
        <span className="rounded-[8px] border border-sun/40 bg-[#141209] px-4 py-2.5 font-sans text-sm font-semibold text-sun shadow-2xl">
          {message}
        </span>
      ) : null}
    </div>
  );

  return [show, note];
}

/** A slide whose feature is not built yet: the same card, "Coming soon" in the middle. */
export function ComingSoonPanel({ what }: { what: string }) {
  const { t } = useLocale();
  return (
    <section
      className="flex min-h-[297px] flex-col items-center justify-center rounded-[9px] border border-chrome-card-line px-4 text-center"
      style={{ background: 'linear-gradient(180deg, #111111 0%, #0c0c0d 100%)' }}
      aria-live="polite"
    >
      <h3 className="font-sans text-[15.5px] font-bold text-sun">{t('common.comingSoon')}</h3>
      <p className="mt-[7px] font-sans text-[10px] text-[#a9a9a9]">{what}</p>
    </section>
  );
}

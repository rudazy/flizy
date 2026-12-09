'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { BellIcon } from './ExploreIcons';
import { useLocale } from './LocaleProvider';
import { DATE_LOCALE } from '../lib/locale';
import { localizeNotice } from '../lib/noticeText';
import type { MessageKey } from '../lib/i18n/messages';
import type { LocaleCode } from '../lib/locale';

type Notice = {
  id: string;
  body: string;
  createdAt: string;
  unread: boolean;
};

const PANEL =
  'absolute right-0 top-[calc(100%+8px)] z-50 w-[min(22rem,calc(100vw-2rem))] rounded-[8px] border border-[#2a2b30] bg-[#101012] text-left shadow-[0_18px_50px_rgba(0,0,0,0.45)]';

function ago(iso: string, t: (key: MessageKey, vars?: Record<string, string>) => string, locale: LocaleCode): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return t('bell.justNow');
  if (min < 60) return t('common.minutesAgo', { n: String(min) });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t('common.hoursAgo', { n: String(hr) });
  const day = Math.floor(hr / 24);
  if (day < 14) return t('common.daysAgo', { n: String(day) });
  return new Date(iso).toLocaleDateString(DATE_LOCALE[locale], { day: 'numeric', month: 'short' });
}

export function NoticeBell({ className, iconSize = 17 }: { className: string; iconSize?: number }) {
  const panelId = useId();
  const { t, locale } = useLocale();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[] | null>(null);
  /** The server's own reason, or true for a failure this screen words itself; worded at render. */
  const [error, setError] = useState<string | true>('');
  const [loading, setLoading] = useState(false);

  const unread = (notices || []).reduce((sum, row) => sum + (row.unread ? 1 : 0), 0);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/notices');
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '');
      const rows = Array.isArray(data?.notices) ? data.notices : [];
      setNotices(
        rows
          .filter((row: Notice) => row && typeof row.id === 'string' && typeof row.body === 'string')
          .map((row: Notice) => ({
            id: row.id,
            body: row.body,
            createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
            unread: row.unread === true,
          }))
      );
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function mark(body: { id: string } | { all: true }) {
    const res = await fetch('/api/notices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return;
    setNotices((current) =>
      (current || []).map((row) => {
        if ('all' in body || row.id === body.id) return { ...row, unread: false };
        return row;
      })
    );
  }

  const label = unread > 0 ? t('bell.labelUnread', { n: String(unread) }) : t('bell.label');

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className={`${className} relative`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
      >
        <BellIcon size={iconSize} />
        {unread > 0 ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-sun" aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div id={panelId} role="dialog" aria-label={t('bell.title')} className={PANEL}>
          <div className="flex items-center justify-between gap-3 border-b border-[#2a2b30] px-3 py-2">
            <p className="m-0 font-sans text-[13px] font-semibold text-[#f5f5f5]">{t('bell.title')}</p>
            {unread > 0 ? (
              <button
                type="button"
                className="min-h-11 px-1 font-sans text-[12px] text-[#f7d047]"
                onClick={() => void mark({ all: true })}
              >
                {t('bell.markAll')}
              </button>
            ) : (
              <button type="button" className="min-h-11 px-1 font-sans text-[12px] text-[#9d9d9d]" onClick={() => setOpen(false)}>
                {t('common.close')}
              </button>
            )}
          </div>
          <div className="max-h-[22rem] overflow-y-auto">
            {loading && !notices ? <p className="m-0 px-3 py-4 font-sans text-[13px] text-[#9d9d9d]">{t('bell.loading')}</p> : null}
            {error ? <p className="m-0 px-3 py-4 font-sans text-[13px] text-[#e0b070]">{error === true ? t('bell.err') : error}</p> : null}
            {notices && notices.length === 0 ? (
              <p className="m-0 px-3 py-4 font-sans text-[13px] text-[#9d9d9d]">{t('bell.empty')}</p>
            ) : null}
            {notices?.map((row) => (
              <button
                key={row.id}
                type="button"
                className="flex min-h-11 w-full flex-col items-start gap-1 border-b border-[#2a2b30] px-3 py-3 text-left last:border-b-0 hover:bg-[#161616]"
                onClick={() => {
                  if (row.unread) void mark({ id: row.id });
                }}
              >
                <span className="flex w-full items-start gap-2">
                  {row.unread ? <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sun" aria-hidden="true" /> : null}
                  <span className="whitespace-pre-wrap font-sans text-[13px] leading-5 text-[#f5f5f5]">{localizeNotice(row.body, t)}</span>
                </span>
                {row.createdAt ? <span className="font-sans text-[11px] text-[#9d9d9d]">{ago(row.createdAt, t, locale)}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

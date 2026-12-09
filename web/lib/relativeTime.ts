import type { MessageKey } from './i18n/messages';

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/**
 * "just now", "5m ago", "3h ago", "2d ago", then a date, in the reader's UI
 * language: `t` from useLocale and `dateLocale` from DATE_LOCALE. `withTime`
 * adds the hour to the date once a week has passed. A date from another year
 * carries its year ("24 Nov 2025"), so last November never reads as this one.
 */
export function relativeTime(iso: string, now: number, t: T, dateLocale: string, withTime = false): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const sec = Math.round((now - at) / 1000);
  if (sec < 60) return t('common.justNow');
  if (sec < 3600) return t('common.minutesAgo', { n: String(Math.floor(sec / 60)) });
  if (sec < 86400) return t('common.hoursAgo', { n: String(Math.floor(sec / 3600)) });
  if (sec < 86400 * 7) return t('common.daysAgo', { n: String(Math.floor(sec / 86400)) });
  const otherYear = new Date(at).getFullYear() !== new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(dateLocale, {
    month: 'short',
    day: 'numeric',
    ...(otherYear ? { year: 'numeric' } : {}),
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

/**
 * UI language codes for Flizy web.
 * @username stays ASCII; display names and UI copy may be any locale.
 */

export const LOCALES = ['en', 'ko', 'zh', 'id'] as const;
export type LocaleCode = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: LocaleCode = 'en';

export const LOCALE_LABELS: Record<LocaleCode, string> = {
  en: 'English',
  ko: '한국어',
  zh: '中文',
  id: 'Bahasa Indonesia',
};

export function normalizeLocale(raw: unknown): LocaleCode {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  if (s === 'en' || s.startsWith('en-')) return 'en';
  if (s === 'ko' || s.startsWith('ko-')) return 'ko';
  if (s === 'zh' || s.startsWith('zh-')) return 'zh';
  if (s === 'id' || s.startsWith('id-')) return 'id';
  return DEFAULT_LOCALE;
}

export function isLocaleCode(raw: unknown): raw is LocaleCode {
  return (LOCALES as readonly string[]).includes(String(raw || '').trim().toLowerCase());
}

/** Cookie for guests (signup / login / marketing) before account exists. */
export const LOCALE_COOKIE = 'flizy_locale';

/** The Intl tag dates are written with in each UI language (English keeps day-month-year). */
export const DATE_LOCALE: Record<LocaleCode, string> = {
  en: 'en-GB',
  ko: 'ko-KR',
  zh: 'zh-CN',
  id: 'id-ID',
};

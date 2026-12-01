import { cookies } from 'next/headers';
import { LOCALE_COOKIE, normalizeLocale, type LocaleCode } from '../locale';
import { t, type MessageKey } from './messages';

/**
 * The visitor's UI language on a server-rendered page: the language cookie the
 * client keeps (components/LocaleProvider.tsx), English without one. A link
 * preview fetches without the cookie, so it always reads English.
 */
export async function requestLocale(): Promise<LocaleCode> {
  try {
    return normalizeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch {
    return normalizeLocale(undefined);
  }
}

/**
 * A page's tab title in the visitor's language, for generateMetadata. A link
 * preview fetch has no language cookie, so it gets the English.
 */
export async function localTitle(key: MessageKey, vars?: Record<string, string>): Promise<string> {
  return t(await requestLocale(), key, vars);
}

/** t() bound to the visitor's language, for server components. */
export async function serverT(): Promise<{ locale: LocaleCode; t: (key: MessageKey, vars?: Record<string, string>) => string }> {
  const locale = await requestLocale();
  return { locale, t: (key, vars) => t(locale, key, vars) };
}

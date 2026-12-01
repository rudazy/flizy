import { hasOwnText, type MessageKey } from './messages.ts';
import type { LocaleCode } from '../locale';

/**
 * The line above the English Terms and Privacy text, for a reader in another
 * language: the page is English and the English applies. Only a language with
 * its own text for it gets the line, so English and an untranslated language
 * show the page as it is.
 */
export function legalNote({ locale, t }: { locale: LocaleCode; t: (key: MessageKey) => string }): { text: string; lang: string } | undefined {
  if (locale === 'en' || !hasOwnText(locale, 'legal.englishApplies')) return undefined;
  return { text: t('legal.englishApplies'), lang: locale };
}

/**
 * The money words, one Indonesian term each, used on every screen.
 * test/i18nCoverage.test.js holds every Indonesian string to it: where the
 * English says the word, the Indonesian must use the term in any affixed form
 * (terkirim, mengirim, menerima, penukaran: a k or t may drop after me- or pe-).
 *
 * Amounts, addresses, transaction hashes and token symbols are never
 * translated.
 */

export type GlossaryEntry = {
  /** The English word, as it appears in a sentence. */
  english: string;
  /** Matches the English word and its forms. */
  englishForms: RegExp;
  /** The Indonesian term. */
  indonesian: string;
  /** Matches the Indonesian term with its affixes. */
  indonesianForms: RegExp;
};

export const MONEY_GLOSSARY: readonly GlossaryEntry[] = [
  { english: 'send', englishForms: /\b(send|sends|sending|sent)\b/i, indonesian: 'kirim', indonesianForms: /kirim|ngirim/i },
  { english: 'receive', englishForms: /\b(receive|receives|receiving|received)\b/i, indonesian: 'terima', indonesianForms: /terima|nerima/i },
  { english: 'claim', englishForms: /\b(claim|claims|claiming|claimed)\b/i, indonesian: 'klaim', indonesianForms: /klaim/i },
  { english: 'balance', englishForms: /\b(balance|balances)\b/i, indonesian: 'saldo', indonesianForms: /saldo/i },
  { english: 'fee', englishForms: /\b(fee|fees)\b/i, indonesian: 'biaya', indonesianForms: /biaya/i },
  { english: 'swap', englishForms: /\b(swap|swaps|swapping|swapped)\b/i, indonesian: 'tukar', indonesianForms: /tukar|nukar/i },
];

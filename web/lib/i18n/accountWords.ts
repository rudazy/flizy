import type { MessageKey } from './messages';

/**
 * The errors lib/passwordPolicy.ts returns, by their English, so the change
 * password sheet shows them in the reader's language. The policy itself stays
 * English because the server returns the same text. test/i18nCoverage.test.js
 * reads the policy source and fails on an error that has no key here.
 */
export const PASSWORD_ERROR_KEYS: Record<string, MessageKey> = {
  'Password must be at least 8 characters': 'acct.pw.err.min',
  'Password is too long': 'acct.pw.err.long',
  'Password must include a letter': 'acct.pw.err.letter',
  'Password must include a number': 'acct.pw.err.number',
  'Password must include a special character (e.g. !@#$%)': 'acct.pw.err.special',
};

/** A password policy error in the reader's language, or as written when it has no key. */
export function localPasswordError(error: string, t: (key: MessageKey) => string): string {
  const key = PASSWORD_ERROR_KEYS[error];
  return key ? t(key) : error;
}

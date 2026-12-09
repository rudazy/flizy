/**
 * A payment notice, worded in the reader's language.
 *
 * Notices are stored as English sentences (web/lib/payNotice.ts
 * formatPaymentReceived, and lib/api/paymentWatcher.js, which writes the same
 * shape). The bell rewrites that shape at display time, so notices already
 * stored read in Indonesian too, with no change to what is saved or to chat.
 * Only the words change: the amount, the asset, the sender's name, the note
 * and the link are kept exactly as stored. A body that is not that shape is
 * shown as it is.
 */

import type { MessageKey } from './i18n/messages';

type T = (key: MessageKey, vars?: Record<string, string>) => string;

const RECEIVED = /^You received (\S+) (\S+) from (.+)\.$/;
const FEE = /^Flizy kept (\S+) (\S+) as the business fee on (\S+) \2\.$/;
const FOR = /^For: (.+)$/;
const WALLET = /^It is in your Flizy wallet: (\S+)$/;
/** The sender label a claim payout uses (lib/handlers/claims.js, web/lib/claimPayout.ts). */
const HELD_CLAIM = 'a held claim';

export function localizeNotice(body: string, t: T): string {
  const lines = String(body).split('\n');
  const head = RECEIVED.exec(lines[0] || '');
  if (!head) return body;
  const out = [
    t('bell.received', {
      amount: head[1],
      asset: head[2],
      from: head[3] === HELD_CLAIM ? t('bell.fromClaim') : head[3],
    }),
  ];
  for (const line of lines.slice(1)) {
    const fee = FEE.exec(line);
    const forNote = FOR.exec(line);
    const wallet = WALLET.exec(line);
    if (fee) out.push(t('bell.businessFee', { fee: fee[1], asset: fee[2], price: fee[3] }));
    else if (forNote) out.push(t('bell.for', { note: forNote[1] }));
    else if (wallet) out.push(t('bell.inWallet', { url: wallet[1] }));
    else if (line === '') out.push('');
    // Any other line means a shape this does not know: show the notice as stored.
    else return body;
  }
  return out.join('\n');
}

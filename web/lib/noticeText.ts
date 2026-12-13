/**
 * A payment notice, worded in the reader's language.
 *
 * Notices are stored as English sentences (web/lib/payNotice.ts
 * formatPaymentReceived, and lib/api/paymentWatcher.js, which writes the same
 * shape; and a merchant request's paid notices, web/lib/merchantNotice.ts and
 * lib/merchantNotice.js). The bell rewrites those shapes at display time, so
 * notices already stored read in Indonesian too, with no change to what is
 * saved or to chat. Only the words change: the amount, the asset, the names,
 * the note, the order number and the link are kept exactly as stored. A body
 * that is not one of those shapes is shown as it is.
 */

import type { MessageKey } from './i18n/messages';

type T = (key: MessageKey, vars?: Record<string, string>) => string;

const RECEIVED = /^You received (\S+) (\S+) from (.+)\.$/;
/** The business fee line older payment notices carried; no longer shown (the fee is in history). */
const FEE = /^Flizy kept (\S+) (\S+) as the business fee on (\S+) \2\.$/;
const FOR = /^For: (.+)$/;
const WALLET = /^It is in your Flizy wallet: (\S+)$/;
/** The sender label a claim payout uses (lib/handlers/claims.js, web/lib/claimPayout.ts). */
const HELD_CLAIM = 'a held claim';

/**
 * A merchant request paid (web/lib/merchantNotice.ts and lib/merchantNotice.js):
 * to the business, and to the customer. "from" can only be @username or
 * "a customer", so an order number holding " from " still reads right.
 */
const MERCHANT_PAID = /^Payment received: (\S+) (\S+)(?: for (.+))? from (@[a-z][a-z0-9]{2,23}|a customer)\. Verified on (.+?)\. Details: (\S+)$/;
const PAYER_PAID = /^Paid: (\S+) (\S+) to (.+?)(?: for (.+))?\. Verified on (.+?)\. Details: (\S+)$/;
const TESTNET = 'Testnet: no real value.';

/** A merchant notice in the reader's language, or null when the body is not one. */
function localizeMerchant(lines: string[], t: T): string | null {
  if (lines.length !== 2 || lines[1] !== TESTNET) return null;
  const m = MERCHANT_PAID.exec(lines[0]);
  if (m) {
    const from = m[4] === 'a customer' ? t('bell.aCustomer') : m[4];
    const vars = { amount: m[1], asset: m[2], from, network: m[5], url: m[6] };
    return [m[3] ? t('bell.merchantPaidFor', { ...vars, ref: m[3] }) : t('bell.merchantPaid', vars), t('bell.testnet')].join('\n');
  }
  const p = PAYER_PAID.exec(lines[0]);
  if (p) {
    const business = p[3] === 'the business' ? t('bell.theBusiness') : p[3];
    const vars = { amount: p[1], asset: p[2], business, network: p[5], url: p[6] };
    return [p[4] ? t('bell.paidToFor', { ...vars, ref: p[4] }) : t('bell.paidTo', vars), t('bell.testnet')].join('\n');
  }
  return null;
}

export function localizeNotice(body: string, t: T): string {
  const lines = String(body).split('\n');
  const merchant = localizeMerchant(lines, t);
  if (merchant) return merchant;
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
    if (fee) continue;
    if (forNote) out.push(t('bell.for', { note: forNote[1] }));
    else if (wallet) out.push(t('bell.inWallet', { url: wallet[1] }));
    else if (line === '') out.push('');
    // Any other line means a shape this does not know: show the notice as stored.
    else return body;
  }
  return out.join('\n');
}

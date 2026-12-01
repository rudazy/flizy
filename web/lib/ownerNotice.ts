/**
 * A security notice to the owner of an account: an API key created, revoked or
 * given new permissions, or a large API payout accepted. It goes to the
 * account's email when that email is verified, and otherwise to every chat app
 * the account linked. An unverified address is never used: it may not be the
 * owner's, and the notice names the key or the payout.
 *
 * Returns true when the notice went out, and also when the owner has no way to
 * be reached (no verified email, no linked chat): there is nothing to retry, so
 * the caller marks it done rather than trying it on every run and holding up
 * everyone else's. Returns false only for a failure worth retrying.
 *
 * The database, the mailer and the chat sender are passed in, so tests can
 * drive this without any of them.
 */

import type { MailSender } from './sendMail.ts';

type DbError = { message?: string } | null;
type Query = {
  select(cols: string): Query;
  eq(col: string, value: unknown): Query;
  maybeSingle(): PromiseLike<{ data: unknown; error: DbError }>;
};
export type NoticeDb = { from: (table: string) => unknown };
/** sender: which address it is mailed from; a chat message ignores it. */
export type NoticeBody = { subject: string; text: string; sender?: MailSender };

export type NoticeSenders = {
  /** Mails the account's email; true when it was sent. */
  mail: (accountId: string, body: NoticeBody) => Promise<boolean>;
  /** Messages every linked chat app; how many it queued. */
  chat: (accountId: string, text: string) => Promise<number>;
};

export async function warnOwner(db: NoticeDb, accountId: string, body: NoticeBody, send: NoticeSenders): Promise<boolean> {
  const { data, error } = await (db.from('accounts') as Query).select('email, email_verified_at').eq('id', accountId).maybeSingle();
  if (error) return false;
  const row = data as { email: string | null; email_verified_at: string | null } | null;
  if (row?.email && row.email_verified_at) return send.mail(accountId, body).catch(() => false);
  const queued = await send.chat(accountId, `${body.subject}\n\n${body.text}`).catch(() => -1);
  // -1: the chat send failed, so try again later. 0: no chat linked, nothing to retry.
  return queued >= 0;
}

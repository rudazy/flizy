import type { SupabaseClient } from '@supabase/supabase-js';
import { mailOwner } from './securityNotice';
import { notifyAllChannels } from './notifyChannels';
import { warnOwner, type NoticeBody } from './ownerNotice';

/**
 * How a platform owner is warned: the owner's verified email, or their linked
 * chat apps (web/lib/ownerNotice.ts). Used for API key notices (mailKeyEvents,
 * web/lib/apiPlatforms.ts) and large payouts (POST /api/v1/payouts).
 */
export function keyNoticeSender(db: SupabaseClient): (accountId: string, body: NoticeBody) => Promise<boolean> {
  return (accountId, body) =>
    warnOwner(db, accountId, body, {
      mail: (id, mail) => mailOwner(db, id, mail),
      chat: (id, text) => notifyAllChannels(id, text),
    });
}

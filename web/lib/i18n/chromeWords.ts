import type { MessageKey } from './messages';
import type { FeatureFlags } from '../features.ts';
import { PLACES, normalizeQuery, placeShown, type SearchResult } from '../searchIndex.ts';

/**
 * Frame words that lib/ keeps in English, as keys. lib/searchIndex.ts names
 * every place by its English title (and matches what people type against its
 * English keywords); lib/googleLoginCopy.ts words a Google sign-in that did not
 * finish. test/i18nCoverage.test.js holds both lists equal to their source.
 */

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/** Title and subtitle keys for each place, by its English title. */
export const PLACE_KEYS: Record<string, { title: MessageKey; subtitle: MessageKey }> = {
  Home: { title: 'place.home', subtitle: 'place.home.sub' },
  Claims: { title: 'place.claims', subtitle: 'place.claims.sub' },
  Go: { title: 'place.go', subtitle: 'place.go.sub' },
  Invite: { title: 'place.invite', subtitle: 'place.invite.sub' },
  'Send money': { title: 'place.send', subtitle: 'place.send.sub' },
  Recent: { title: 'place.recent', subtitle: 'place.recent.sub' },
  Wallet: { title: 'place.wallet', subtitle: 'place.wallet.sub' },
  History: { title: 'place.history', subtitle: 'place.history.sub' },
  Fund: { title: 'place.fund', subtitle: 'place.fund.sub' },
  Scan: { title: 'place.scan', subtitle: 'place.scan.sub' },
  Swap: { title: 'place.swap', subtitle: 'place.swap.sub' },
  'Explore tasks': { title: 'place.tasks', subtitle: 'place.tasks.sub' },
  'Create a task': { title: 'place.newTask', subtitle: 'place.newTask.sub' },
  Tokens: { title: 'place.tokens', subtitle: 'place.tokens.sub' },
  NFTs: { title: 'place.nfts', subtitle: 'place.nfts.sub' },
  'My NFTs': { title: 'place.myNfts', subtitle: 'place.myNfts.sub' },
  Mints: { title: 'place.mints', subtitle: 'place.mints.sub' },
  'Create a collection': { title: 'place.newCollection', subtitle: 'place.newCollection.sub' },
  Profile: { title: 'place.profile', subtitle: 'place.profile.sub' },
  Projects: { title: 'place.projects', subtitle: 'place.projects.sub' },
  'Pay me': { title: 'place.pay', subtitle: 'place.pay.sub' },
  Language: { title: 'place.language', subtitle: 'place.language.sub' },
  Country: { title: 'place.country', subtitle: 'place.country.sub' },
  Chat: { title: 'place.chat', subtitle: 'place.chat.sub' },
  Platforms: { title: 'place.platforms', subtitle: 'place.platforms.sub' },
  Trusted: { title: 'place.trusted', subtitle: 'place.trusted.sub' },
  PIN: { title: 'place.pin', subtitle: 'place.pin.sub' },
  Limits: { title: 'place.limits', subtitle: 'place.limits.sub' },
  Security: { title: 'place.security', subtitle: 'place.security.sub' },
  'How Flizy works': { title: 'place.guide', subtitle: 'place.guide.sub' },
};

/** A place result in the reader's language; any other result as it came. */
export function localResult(result: SearchResult, t: T): SearchResult {
  const keys = result.kind === 'place' ? PLACE_KEYS[result.title] : undefined;
  return keys ? { ...result, title: t(keys.title), subtitle: t(keys.subtitle) } : result;
}

/**
 * Places whose name in the reader's language starts a word with what was
 * typed, so "dompet" finds Wallet. The English matching in lib/searchIndex.ts
 * still runs; this only adds what it cannot know.
 */
export function matchLocalPlaces(raw: string, t: T, flags?: FeatureFlags, limit = 6): SearchResult[] {
  const q = normalizeQuery(raw);
  if (!q) return [];
  return PLACES.filter((p) => placeShown(p, flags) && PLACE_KEYS[p.title])
    .filter((p) => {
      const name = normalizeQuery(t(PLACE_KEYS[p.title].title));
      return name === q || name.startsWith(q) || name.split(' ').some((word) => word.startsWith(q));
    })
    .slice(0, limit)
    .map((p) => ({ kind: 'place' as const, title: p.title, subtitle: p.subtitle, href: p.href }));
}

/** Keys for the codes lib/googleLoginCopy.ts words. An unknown code has none. */
export const GOOGLE_ERROR_KEYS: Record<string, MessageKey> = {
  unavailable: 'login.g.unavailable',
  cancelled: 'login.g.cancelled',
  expired: 'login.g.expired',
  failed: 'login.g.failed',
  no_account: 'login.g.no_account',
  unverified: 'login.g.unverified',
  limited: 'login.g.limited',
};

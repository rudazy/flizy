import type { MessageKey } from './messages';

/**
 * Project words that lib/ and the stored project write in English, as keys, so
 * the project screens show them in the reader's language. The English stays
 * where it is made: activity lines in lib/tasks.ts (activityFrom), image errors
 * in lib/projectImage.ts, link labels saved with the project (LINK_LABEL in
 * components/AccountProjects.tsx). test/i18nCoverage.test.js reads each source
 * and fails on a line that has no key here.
 */

/** One project activity line, or null for a line this does not know. */
export function projectActivityText(label: string): { key: MessageKey; vars: Record<string, string> } | null {
  let m = /^Published #(\d+) ([\s\S]*)$/.exec(label);
  if (m) return { key: 'proj.act.published', vars: { ref: m[1], title: m[2] } };
  m = /^#(\d+) is under review$/.exec(label);
  if (m) return { key: 'proj.act.review', vars: { ref: m[1] } };
  m = /^Winners published for #(\d+)$/.exec(label);
  if (m) return { key: 'proj.act.winners', vars: { ref: m[1] } };
  m = /^#(\d+) was cancelled$/.exec(label);
  if (m) return { key: 'proj.act.cancelled', vars: { ref: m[1] } };
  return null;
}

/** The errors lib/projectImage.ts throws, by their English. */
export const IMAGE_ERROR_KEYS: Record<string, MessageKey> = {
  'Use a PNG, JPG, or WebP image.': 'proj.img.type',
  'The image must be 8 MB or less.': 'proj.img.size',
  'Could not read that image.': 'proj.img.read',
  'That picture is too detailed. Try another.': 'proj.img.detail',
};

/**
 * Saved link labels that are words rather than names. X, Telegram and GitHub
 * read the same in every language, so they have no entry and show as saved.
 */
export const STORED_LINK_KEYS: Record<string, MessageKey> = {
  Website: 'proj.link.website',
  Docs: 'proj.link.docs',
  Link: 'proj.link.link',
};

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/** An activity line in the reader's language, or as written when it has no key. */
export function localActivity(label: string, t: T): string {
  const hit = projectActivityText(label);
  return hit ? t(hit.key, hit.vars) : label;
}

/** An image error in the reader's language; anything else reads as a failed read. */
export function localImageError(err: unknown, t: T): string {
  const key = err instanceof Error ? IMAGE_ERROR_KEYS[err.message] : undefined;
  return t(key || 'proj.img.read');
}

/** A saved link label in the reader's language, or as saved. */
export function localLinkLabel(label: string, t: T): string {
  const key = STORED_LINK_KEYS[label];
  return key ? t(key) : label;
}

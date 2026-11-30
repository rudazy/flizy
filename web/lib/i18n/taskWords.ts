import type { MessageKey } from './messages';

/**
 * Task words as message keys. Category, level and requirement are keyed by
 * the stored value (TASK_CATEGORIES, TASK_LEVELS and the requirement kinds in
 * lib/tasks.ts); an unknown value has no key and the caller shows nothing for it.
 */
export const CATEGORY_KEYS: Record<string, MessageKey> = {
  social: 'tasks.cat.social',
  onchain: 'tasks.cat.onchain',
  community: 'tasks.cat.community',
  content: 'tasks.cat.content',
};
export const LEVEL_KEYS: Record<string, MessageKey> = {
  beginner: 'task.level.beginner',
  intermediate: 'task.level.intermediate',
  advanced: 'task.level.advanced',
};
export const REQUIREMENT_KEYS: Record<string, MessageKey> = {
  x_post: 'task.req.x_post',
  link: 'task.req.link',
  text: 'task.req.text',
};

/**
 * The key and values for a task clock that lib/taskTime.ts wrote in English
 * ("Ends in 3d", "2d 14h", "Ended", "Under review"), so the card and the task
 * page show it in the reader's language. lib/taskTime.ts stays the one place
 * the clock is worked out; test/i18nCoverage.test.js feeds its every shape
 * through this and fails on one that has no key.
 */
export function taskClockText(text: string): { key: MessageKey; vars?: Record<string, string> } | null {
  const fixed: Record<string, MessageKey> = {
    Ended: 'task.ended',
    Closing: 'task.closing',
    Completed: 'task.state.completed',
    Cancelled: 'task.state.cancelled',
    'Under review': 'task.state.review',
  };
  if (fixed[text]) return { key: fixed[text] };
  let m = /^Ends in (\d+)([mhd])$/.exec(text);
  if (m) return { key: m[2] === 'm' ? 'task.endsM' : m[2] === 'h' ? 'task.endsH' : 'task.endsD', vars: { n: m[1] } };
  m = /^(\d+)d (\d+)h$/.exec(text);
  if (m) return { key: 'task.daysHours', vars: { d: m[1], h: m[2] } };
  m = /^(\d+)h (\d+)m$/.exec(text);
  if (m) return { key: 'task.hoursMinutes', vars: { h: m[1], m: m[2] } };
  m = /^(\d+)m$/.exec(text);
  if (m) return { key: 'task.minutes', vars: { m: m[1] } };
  return null;
}

/** taskClockText applied with a t(), or the text as written when it has no key. */
export function localTaskClock(text: string, t: (key: MessageKey, vars?: Record<string, string>) => string): string {
  const hit = taskClockText(text);
  return hit ? t(hit.key, hit.vars) : text;
}

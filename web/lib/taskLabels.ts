/**
 * The tones a task's level chip is shown with, shared by the Explore card and
 * the public task page so the two never disagree.
 *
 * Keys match TASK_LEVELS in lib/tasks.ts. An unknown value has no entry, and
 * the caller shows nothing for it. The words for category, level and
 * requirement are in the message catalog (lib/i18n/taskWords.ts).
 */

/** Border, fill and text for a level chip. Green, gold and amber: easy to hard. */
export const LEVEL_TONES: Record<string, string> = {
  beginner: 'border-[#1f5a38] bg-[#0d1a12] text-[#4ade80]',
  intermediate: 'border-[#5a4a1c] bg-[#1b170b] text-sun',
  advanced: 'border-[#6a3a1c] bg-[#1d120a] text-[#f0a35c]',
};

/**
 * The relative time History and Scan rows show (web/lib/relativeTime.ts).
 *
 * Covers: minutes, hours and days ago; then a date in the reader's language,
 * Indonesian included (Agu, and 18.35 with a dot); the hour once a week has
 * passed when asked; and the year only when the date is from another year.
 *
 * Run: node --test test/relativeTime.test.js
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

let relativeTime;
before(async () => {
  ({ relativeTime } = await import('../web/lib/relativeTime.ts'));
});

const t = (key, vars = {}) => `${key}${vars.n ? `:${vars.n}` : ''}`;
// Local times, so the expected text does not depend on the machine's zone.
const NOW = new Date(2026, 11, 9, 12, 0).getTime();

describe('relativeTime', () => {
  it('counts minutes, hours and days for the last week', () => {
    assert.equal(relativeTime(new Date(NOW - 30_000).toISOString(), NOW, t, 'en-GB'), 'common.justNow');
    assert.equal(relativeTime(new Date(NOW - 5 * 60_000).toISOString(), NOW, t, 'en-GB'), 'common.minutesAgo:5');
    assert.equal(relativeTime(new Date(NOW - 3 * 3_600_000).toISOString(), NOW, t, 'en-GB'), 'common.hoursAgo:3');
    assert.equal(relativeTime(new Date(NOW - 2 * 86_400_000).toISOString(), NOW, t, 'en-GB'), 'common.daysAgo:2');
  });

  it('this year: day and month, with the hour when asked, in the reader\'s format', () => {
    const aug = new Date(2026, 7, 24, 18, 35).toISOString();
    assert.equal(relativeTime(aug, NOW, t, 'id-ID'), '24 Agu');
    assert.equal(relativeTime(aug, NOW, t, 'id-ID', true), '24 Agu, 18.35');
    assert.equal(relativeTime(aug, NOW, t, 'en-GB', true), '24 Aug, 18:35');
  });

  it('another year: the year too', () => {
    const lastNov = new Date(2025, 10, 24, 18, 35).toISOString();
    assert.equal(relativeTime(lastNov, NOW, t, 'id-ID'), '24 Nov 2025');
    assert.equal(relativeTime(lastNov, NOW, t, 'id-ID', true), '24 Nov 2025, 18.35');
    assert.equal(relativeTime(lastNov, NOW, t, 'en-GB'), '24 Nov 2025');
  });

  it('an unreadable date is empty', () => {
    assert.equal(relativeTime('not a date', NOW, t, 'en-GB'), '');
  });
});

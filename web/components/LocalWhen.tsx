'use client';

import { useEffect, useState } from 'react';
import { formatRemaining, formatTaskDate, formatTaskInstant } from '../lib/taskTime';
import { DATE_LOCALE } from '../lib/locale';
import { localTaskClock } from '../lib/i18n/taskWords';
import { useLocale } from './LocaleProvider';

/**
 * A stored instant, first in UTC, then in the viewer's zone.
 *
 * The first paint is UTC on purpose. Formatting with the browser zone during
 * render disagrees with the server, and the page hydrates with the wrong time
 * or a warning. The effect replaces it once the zone is known, in the reader's
 * language; English uses the browser's own date format.
 */
export function LocalWhen({
  iso,
  kind,
}: {
  iso: string;
  kind: 'date' | 'instant' | 'remaining';
}) {
  const { t, locale } = useLocale();
  const [text, setText] = useState(() => fallback(iso, kind));

  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const dateLocale = locale === 'en' ? undefined : DATE_LOCALE[locale];
    if (kind === 'remaining') setText(localTaskClock(formatRemaining(iso, Date.now()), t));
    else if (kind === 'date') setText(formatTaskDate(iso, zone, dateLocale));
    else setText(formatTaskInstant(iso, zone, dateLocale));
  }, [iso, kind, locale, t]);

  return <time dateTime={iso}>{text}</time>;
}

function fallback(iso: string, kind: 'date' | 'instant' | 'remaining'): string {
  if (kind === 'remaining') return '';
  if (kind === 'date') return formatTaskDate(iso, 'UTC', 'en-US');
  return formatTaskInstant(iso, 'UTC', 'en-US');
}

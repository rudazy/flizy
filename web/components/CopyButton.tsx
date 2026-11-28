'use client';

import { useState } from 'react';
import { useLocale } from './LocaleProvider';

export function CopyButton({
  value,
  label,
  className = '',
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const { t } = useLocale();
  const [done, setDone] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      setDone(false);
    }
  }

  return (
    <button type="button" className={`btn btn-ghost text-sm ${className}`} onClick={onCopy}>
      {done ? t('pay.copied') : label ?? t('common.copy')}
    </button>
  );
}

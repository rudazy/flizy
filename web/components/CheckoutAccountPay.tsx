'use client';

import { useState } from 'react';
import { useLocale } from './LocaleProvider';

/**
 * Pay a Flizy Pay API checkout from the signed-in account's Flizy wallet
 * (/api/checkout/[id]/pay). The server decides whether the PIN is needed, from
 * what will be sent; this asks for it only when told to. The amount is what the
 * checkout still lacks, decided by the server too.
 */
export function CheckoutAccountPay({ id, amount, assetLabel, platformName }: { id: string; amount: string; assetLabel: string; platformName: string }) {
  const { t } = useLocale();
  const [pin, setPin] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [done, setDone] = useState<{ state: string; received: string; explorerUrl: string } | null>(null);

  async function pay() {
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(`/api/checkout/${id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(needPin ? { pin } : {}),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        if (body.code === 'PIN_REQUIRED' || body.code === 'PIN_WRONG') setNeedPin(true);
        setMsg(typeof body.error === 'string' ? body.error : t('pay.errPay'));
        return;
      }
      setDone({ state: String(body.state || ''), received: String(body.received || ''), explorerUrl: String(body.explorerUrl || '') });
    } catch {
      setMsg(t('checkout.errNothingSent'));
    } finally {
      setBusy(false);
      setPin('');
    }
  }

  if (done) {
    return (
      <div className="space-y-2">
        <div className="alert alert-ok text-sm">
          {done.state === 'confirmed'
            ? t('checkout.paidTo', { amount, unit: assetLabel, platform: platformName })
            : t('checkout.partial', { amount: done.received, unit: assetLabel })}
        </div>
        {done.explorerUrl ? (
          <a href={done.explorerUrl} target="_blank" rel="noreferrer noopener" className="text-sm text-sun no-underline hover:opacity-80">
            {t('pay.viewOnExplorer')}
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {needPin ? (
        <input
          className="input"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          aria-label="PIN"
          placeholder="PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value.trim())}
          disabled={busy}
        />
      ) : null}
      <button type="button" className="btn btn-primary w-full py-3" disabled={busy || (needPin && !pin)} onClick={() => void pay()}>
        {busy ? t('pay.paying') : t('checkout.payFromFlizy', { amount, unit: assetLabel })}
      </button>
      {msg ? (
        <div className="alert alert-error text-sm" role="alert">
          {msg}
        </div>
      ) : null}
    </div>
  );
}

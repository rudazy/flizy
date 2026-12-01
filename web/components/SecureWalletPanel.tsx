'use client';

import { useCallback, useEffect, useState } from 'react';
import { SecretInput } from './AccountConnections';
import { ChevronDownIcon } from './ExploreIcons';
import { useLocale } from './LocaleProvider';
import { DATE_LOCALE } from '../lib/locale';

/**
 * Secure this wallet, steps 1 and 2: a passkey on the wallet, then Flizy's
 * daily spending permissions signed by it (web/lib/custody/ceremony.ts).
 * A closed section of the Security card, under its settings.
 *
 * Shown to pilot accounts, with every step, and to accounts with a Flizy Pay
 * API platform, with the passkey step only: they need the passkey to sign their
 * API payout allowance on Developers, and step 2 would change how their chat
 * payments are sent. Everyone else gets nothing from the status call and this
 * renders nothing, heading included. Ownership still sits with Flizy after
 * both steps, and the section says so.
 */

type Status = {
  pilot: boolean;
  /** 'full' for the pilot, 'passkey' for an API platform owner (step 1 only). */
  access?: 'full' | 'passkey';
  walletReady: boolean;
  passkeys: Array<{ status: string; addedAt: string | null }>;
  delegations: Array<{ symbol: string; expiresAt: string }>;
};

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64 = (text: string) => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

const LABEL: Record<string, string> = { ETH: '0.1 ETH', FLZ: '1,000 FLZ', TUSD: '50 tUSD' };

/** `fallback` is the reader's own wording for a refusal that came with no reason. */
async function post(path: string, body: unknown, fallback: string): Promise<Record<string, unknown>> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : fallback);
  return data;
}

export function SecureWalletPanel() {
  const { t, locale } = useLocale();
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'' | 'passkey' | 'sign'>('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/custody/status', { cache: 'no-store' });
      if (res.ok) setStatus((await res.json()) as Status);
    } catch {
      // No card is better than a broken one.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!status?.access) return null;
  const full = status.access === 'full';

  const added = status.passkeys.filter((p) => p.status === 'added');
  const pending = status.passkeys.some((p) => p.status === 'pending');
  const live = new Map(status.delegations.map((d) => [d.symbol, d.expiresAt]));
  const expires = status.delegations.map((d) => d.expiresAt).sort()[0];

  async function addPasskey(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy('passkey');
    try {
      if (!window.PublicKeyCredential) throw new Error(t('acct.wallet.noBrowser'));
      const o = (await post('/api/custody/passkey', { action: 'begin', password }, t('acct.wallet.error'))) as {
        challenge: string;
        rpName: string;
        userId: string;
        userName: string;
        excludeKeyIds: string[];
        timeoutMs: number;
      };
      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge: fromB64(o.challenge),
          rp: { name: o.rpName, id: window.location.hostname },
          user: { id: fromB64(o.userId), name: o.userName, displayName: o.userName },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
          attestation: 'none',
          timeout: o.timeoutMs,
          excludeCredentials: o.excludeKeyIds.map((id) => ({ type: 'public-key' as const, id: fromB64(id) })),
        },
      })) as PublicKeyCredential | null;
      if (!cred) throw new Error(t('acct.wallet.noneMade'));
      const response = cred.response as AuthenticatorAttestationResponse;
      const spki = typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
      if (!spki) throw new Error(t('acct.wallet.noKey'));
      setPassword('');
      setAsking(false);
      await post('/api/custody/passkey', {
        action: 'finish',
        credentialId: b64(cred.rawId),
        clientDataJSON: b64(response.clientDataJSON),
        publicKey: b64(spki),
        publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
      }, t('acct.wallet.error'));
    } catch (err) {
      setError(err instanceof Error && err.name !== 'NotAllowedError' ? err.message : t('acct.wallet.notMade'));
    } finally {
      setBusy('');
      await load();
    }
  }

  async function signPermissions() {
    setError('');
    setBusy('sign');
    try {
      const { keyIds, requests } = (await post('/api/custody/delegations', { action: 'begin' }, t('acct.wallet.error'))) as {
        keyIds: string[];
        requests: Array<{ id: string; symbol: string; challenge: string }>;
      };
      const answers = [];
      // One tap per asset: each permission is its own digest.
      for (const r of requests) {
        const got = (await navigator.credentials.get({
          publicKey: {
            challenge: fromB64(r.challenge),
            rpId: window.location.hostname,
            allowCredentials: keyIds.map((id) => ({ type: 'public-key' as const, id: fromB64(id) })),
            userVerification: 'required',
          },
        })) as PublicKeyCredential | null;
        if (!got) throw new Error(t('acct.wallet.notSigned'));
        const a = got.response as AuthenticatorAssertionResponse;
        answers.push({
          id: r.id,
          credentialId: b64(got.rawId),
          authenticatorData: b64(a.authenticatorData),
          clientDataJSON: b64(a.clientDataJSON),
          signature: b64(a.signature),
        });
      }
      await post('/api/custody/delegations', { action: 'finish', answers }, t('acct.wallet.error'));
    } catch (err) {
      setError(err instanceof Error && err.name !== 'NotAllowedError' ? err.message : t('acct.wallet.notSigned'));
    } finally {
      setBusy('');
      await load();
    }
  }

  return (
    <details className="group/wallet rounded-[16px] border border-[#26262a] bg-[#0f0f10]">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-4 p-4 text-left [&::-webkit-details-marker]:hidden">
        <span className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[12px] bg-[#2a2210] text-sun" aria-hidden>
          <KeyGlyph />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-sans text-[15.5px] font-semibold text-white">{t('acct.wallet.title')}</span>
          <span className="mt-0.5 block font-sans text-[13px] leading-[1.5] text-[#9a958c]">{t('acct.wallet.sub')}</span>
        </span>
        <ChevronDownIcon size={16} className="shrink-0 text-[#9a958c] transition-transform group-open/wallet:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-[#26262a] px-4 pb-4 pt-3">
        <p className="m-0 font-sans text-[13.5px] leading-relaxed text-[#b7b1a8]">{t(full ? 'acct.wallet.intro' : 'acct.wallet.apiIntro')}</p>
        {!status.walletReady ? (
          <p className="m-0 font-sans text-[13.5px] text-[#e0b070]">{t('acct.wallet.notReady')}</p>
        ) : null}

        <Step n={1} title={t('acct.wallet.step1')} done={added.length > 0}>
          {added.length ? (
            <p className="m-0 font-sans text-[13.5px] text-[#b7b1a8]">
              {added.length === 1 ? t('acct.wallet.onePasskey') : t('acct.wallet.passkeys', { n: String(added.length) })}
            </p>
          ) : pending ? (
            <p className="m-0 font-sans text-[13.5px] text-[#b7b1a8]">{t('acct.wallet.pending')}</p>
          ) : asking ? (
            <form onSubmit={(e) => void addPasskey(e)} className="grid gap-3">
              <SecretInput value={password} onChange={setPassword} placeholder={t('acct.password')} autoFocus />
              <button
                type="submit"
                disabled={busy !== '' || !password}
                className="btn-sun h-[44px] rounded-[10px] font-sans text-[14px] font-semibold disabled:opacity-50"
              >
                {t(busy === 'passkey' ? 'acct.wallet.adding' : 'acct.wallet.make')}
              </button>
            </form>
          ) : (
            <button
              type="button"
              disabled={!status.walletReady || busy !== ''}
              onClick={() => setAsking(true)}
              className="btn-sun h-[44px] rounded-[10px] font-sans text-[14px] font-semibold disabled:opacity-50"
            >
              {t('acct.wallet.add')}
            </button>
          )}
        </Step>

        {full ? (
          <>
            <Step n={2} title={t('acct.wallet.step2')} done={live.size === 3}>
              <p className="m-0 font-sans text-[13.5px] leading-relaxed text-[#b7b1a8]">
                {t('acct.wallet.step2Text', { amounts: Object.values(LABEL).join(', ') })}{' '}
                {expires
                  ? t('acct.wallet.signedUntil', {
                      date: new Date(expires).toLocaleDateString(DATE_LOCALE[locale], { dateStyle: 'medium' }),
                    })
                  : ''}
              </p>
              <button
                type="button"
                disabled={!added.length || busy !== ''}
                onClick={() => void signPermissions()}
                className="h-[44px] rounded-[10px] border border-[#3a3833] bg-[#0c0b0a] font-sans text-[14px] text-white hover:opacity-80 disabled:opacity-50"
              >
                {t(busy === 'sign' ? 'acct.wallet.waiting' : live.size ? 'acct.wallet.signAgain' : 'acct.wallet.sign')}
              </button>
            </Step>

            <Step n={3} title={t('acct.wallet.step3')} done={false}>
              <p className="m-0 font-sans text-[13.5px] text-[#8f877c]">{t('acct.wallet.step3Text')}</p>
            </Step>
          </>
        ) : null}

        {error ? (
          <p className="m-0 font-sans text-[13px] text-[#e0b070]" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <details className="group/step rounded-[14px] border border-[#2e2e33] bg-[#0f0f10]">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-3 p-4 text-left [&::-webkit-details-marker]:hidden">
        <span
          className={`flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full font-sans text-[13px] font-semibold ${
            done ? 'bg-sun text-sun-ink' : 'border border-[#3a3833] text-[#d9d4ca]'
          }`}
        >
          {done ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-label={t('acct.wallet.done')}>
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          ) : (
            n
          )}
        </span>
        <span className="min-w-0 flex-1 font-sans text-[15px] font-semibold text-white">{title}</span>
        <ChevronDownIcon size={16} className="shrink-0 text-[#9a958c] transition-transform group-open/step:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-[#2e2e33] px-4 pb-4 pt-3">{children}</div>
    </details>
  );
}

function KeyGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="8" cy="14" r="4" />
      <path d="M11.5 11.5L20 3M16 7l2 2M18 5l2 2" />
    </svg>
  );
}

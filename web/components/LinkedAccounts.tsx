'use client';

/**
 * Platform identities on the Account tab: GitHub, Discord, X.
 * Bind via OAuth; unlink behind password. Numeric ids never leave the server.
 */

import { useCallback, useEffect, useState } from 'react';
import { HeroArt, PREF_CARD, PrefHero } from './AccountPrefs';
import { BrandTile, ConfirmPassword, GhostButton, InfoNote, LinkedChip, brandCard } from './AccountConnections';
import { useLocale } from './LocaleProvider';
import type { MessageKey } from '../lib/i18n/messages';

/**
 * A message under the hero: a key worded at render, so one set on mount still
 * reads in the language that loads after it, or the server's own text.
 */
type Notice = { key: MessageKey; vars?: Record<string, string>; text?: undefined; tone: 'ok' | 'warn' } | { text: string; key?: undefined; vars?: undefined; tone: 'ok' | 'warn' };

type Identity = {
  channel: string;
  handle: string | null;
  linked_at: string | null;
};

const PLATFORMS: Array<{
  channel: 'github' | 'discord' | 'x';
  label: string;
  startHref: string;
  queryKey: string;
}> = [
  { channel: 'github', label: 'GitHub', startHref: '/api/auth/github/start', queryKey: 'github' },
  {
    channel: 'discord',
    label: 'Discord',
    startHref: '/api/auth/discord/start',
    queryKey: 'discord',
  },
  { channel: 'x', label: 'X', startHref: '/api/auth/x/start', queryKey: 'x' },
];

function callbackMessage(platform: string, status: string): Notice {
  const name = platform === 'x' ? 'X' : platform === 'discord' ? 'Discord' : 'GitHub';
  const vars = { name };
  const map: Record<string, Notice> = {
    linked: { key: 'acct.plat.linked', vars, tone: 'ok' },
    cancelled: { key: 'acct.plat.cancelled', vars, tone: 'warn' },
    identity_taken: { key: 'acct.plat.taken', vars, tone: 'warn' },
    already_linked: { key: 'acct.plat.already', vars, tone: 'warn' },
    state_invalid: { key: 'acct.plat.expired', tone: 'warn' },
    exchange_failed: { key: 'acct.plat.exchange', vars, tone: 'warn' },
    project_required: { key: 'acct.plat.project', tone: 'warn' },
    unauthorized: { key: 'acct.plat.unauthorized', tone: 'warn' },
    rate_limited: { key: 'acct.plat.rateLimited', tone: 'warn' },
    login_required: { key: 'acct.plat.login', tone: 'warn' },
    unavailable: { key: 'acct.plat.unavailable', vars, tone: 'warn' },
    error: { key: 'acct.plat.error', tone: 'warn' },
  };
  return map[status] || map.error;
}

/** Gold seal with a tick, next to a linked platform's name. */
function VerifiedMark() {
  const { t } = useLocale();
  return (
    <svg viewBox="0 0 24 24" aria-label={t('acct.plat.verifiedMark')} role="img" className="h-[20px] w-[20px] shrink-0">
      <path
        fill="#f7d047"
        d="M12 1.8l2.4 1.7 2.9-.3 1.2 2.7 2.7 1.2-.3 2.9 1.7 2.4-1.7 2.4.3 2.9-2.7 1.2-1.2 2.7-2.9-.3L12 22.2l-2.4-1.7-2.9.3-1.2-2.7-2.7-1.2.3-2.9L1.4 12l1.7-2.4-.3-2.9 2.7-1.2 1.2-2.7 2.9.3z"
      />
      <path d="M7.8 12.3l2.8 2.8 5.6-6" fill="none" stroke="#0b0b0b" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LinkedAccounts() {
  const { t } = useLocale();
  const [identities, setIdentities] = useState<Identity[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [unlinking, setUnlinking] = useState<string | null>(null);
  const [password, setPassword] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/identity', { cache: 'no-store' });
      if (!res.ok) {
        setIdentities([]);
        return;
      }
      const body = await res.json();
      setIdentities(Array.isArray(body.identities) ? body.identities : []);
    } catch {
      setIdentities([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    for (const p of PLATFORMS) {
      const status = params.get(p.queryKey);
      if (!status) continue;
      setNotice(callbackMessage(p.channel, status));
      params.delete(p.queryKey);
      const rest = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${rest ? `?${rest}` : ''}`
      );
      break;
    }
  }, []);

  /** Open the password prompt for a row, or close it if it is already open. */
  function toggleUnlink(channel: string) {
    if (unlinking === channel) {
      setUnlinking(null);
      setPassword('');
      setNotice(null);
      return;
    }
    // Clear on every open: a password typed for one platform must never carry
    // over and authorise a different one.
    setUnlinking(channel);
    setPassword('');
    setNotice(null);
  }

  async function confirmUnlink(channel: string) {
    if (!password) {
      setNotice({ key: 'acct.errPassword', tone: 'warn' });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/identity', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(typeof body.error === 'string' && body.error ? { text: body.error, tone: 'warn' } : { key: 'acct.errUnlink', tone: 'warn' });
        return;
      }
      setPassword('');
      setUnlinking(null);
      setNotice({ key: 'acct.plat.unlinked', tone: 'ok' });
      await load();
    } catch {
      setNotice({ key: 'acct.errUnlinkRetry', tone: 'warn' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={PREF_CARD}>
      <PrefHero
        eyebrow={t('acct.plat.eyebrow')}
        title={t('acct.plat.title')}
        accent={t('acct.plat.accent')}
        text={t('acct.plat.text')}
        art={<HeroArt src="/account/platforms-hero.webp" />}
      />

      <div className="grid gap-3 px-4 pb-5 pt-2">
        {notice ? (
          <p
            role="status"
            className={`m-0 rounded-[12px] border px-3.5 py-2.5 font-sans text-[13px] ${
              notice.tone === 'ok' ? 'border-[#1f4a2c] bg-[#0f2a18] text-[#4ade80]' : 'border-[#5a4a1f] bg-[#16130b] text-sun'
            }`}
          >
            {notice.key ? t(notice.key, notice.vars) : notice.text}
          </p>
        ) : null}

        {identities === null ? (
          <p className="m-0 px-1 py-4 font-sans text-[13px] text-[#9a958c]">{t('common.loading')}</p>
        ) : (
          PLATFORMS.map((p) => {
            const row = identities.find((i) => i.channel === p.channel) || null;
            const handle = row?.handle ? `@${row.handle}` : null;
            return (
              <div key={p.channel} className={`rounded-[16px] border p-4 ${brandCard(p.channel, Boolean(row))}`}>
                <div className="flex items-center gap-4">
                  <BrandTile brand={p.channel} dim={!row && p.channel === 'x'} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-sans text-[16px] font-semibold text-white">{p.label}</span>
                      {row ? (
                        <>
                          <VerifiedMark />
                          <LinkedChip />
                        </>
                      ) : null}
                    </div>
                    <p className={`m-0 mt-1 truncate font-sans text-[15px] ${row ? 'font-medium text-sun' : 'text-[#9a958c]'}`}>
                      {row ? handle || t('acct.linked') : t('acct.notLinked')}
                    </p>
                  </div>
                  {row ? (
                    // X stays gated on purpose. Linking X is paused, so unlinking it
                    // would be a one-way door: the row would be gone with no way to
                    // put it back. Do not lift this until X linking works again.
                    <GhostButton disabled={busy || p.channel === 'x'} onClick={() => toggleUnlink(p.channel)}>
                      {unlinking === p.channel ? t('common.cancel') : t('acct.unlink')}
                    </GhostButton>
                  ) : p.channel === 'x' ? (
                    <button
                      type="button"
                      disabled
                      title={t('acct.plat.xUnavailable')}
                      className="btn-sun inline-flex h-[44px] shrink-0 items-center rounded-[10px] px-5 font-sans text-[14px] font-semibold opacity-50"
                    >
                      {t('acct.chat.linkApp', { name: 'X' })}
                    </button>
                  ) : (
                    <a
                      href={p.startHref}
                      className="btn-sun inline-flex h-[44px] shrink-0 items-center rounded-[10px] px-5 font-sans text-[14px] font-semibold no-underline"
                    >
                      {t('acct.chat.linkApp', { name: p.label })}
                    </a>
                  )}
                </div>

                {row ? (
                  <div className="mt-4 flex items-center gap-2.5 border-t border-white/[0.06] pt-3 font-sans text-[13px] text-[#9a958c]">
                    <PersonGlyph />
                    {handle ? <span className="truncate">{handle}</span> : null}
                    {handle ? <span aria-hidden>·</span> : null}
                    <span>{t('acct.plat.verifiedIdentity')}</span>
                  </div>
                ) : null}

                {p.channel === 'x' ? (
                  <div className="mt-3">
                    <InfoNote tone="gold">
                      {t(row ? 'acct.plat.xHeld' : 'acct.plat.xOff')}
                    </InfoNote>
                  </div>
                ) : null}

                {unlinking === p.channel ? (
                  <ConfirmPassword
                    intro={t('acct.plat.unlinkIntro', { name: p.label })}
                    value={password}
                    onChange={setPassword}
                    onSubmit={() => void confirmUnlink(p.channel)}
                    onCancel={() => toggleUnlink(p.channel)}
                    busy={busy}
                    confirmLabel={t('acct.confirmUnlink', { name: p.label })}
                    busyLabel={t('acct.unlinking')}
                  />
                ) : null}
              </div>
            );
          })
        )}

        <div className="mt-1 border-t border-[#26262a] pt-4">
          <InfoNote>{t('acct.plat.onePer')}</InfoNote>
        </div>
      </div>
    </section>
  );
}

function PersonGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6" />
    </svg>
  );
}

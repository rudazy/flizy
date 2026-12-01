'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AccountBackground } from './AccountBackground';
import { useFeatures } from './FeaturesProvider';
import { useLocale } from './LocaleProvider';
import type { MessageKey } from '../lib/i18n/messages';
import { useEffect, useId, useState } from 'react';
import {
  ChartLineIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EthDiamondIcon,
  EyeIcon,
  GlobeIcon,
  LockIcon,
  PeopleIcon,
  PersonIcon,
  ScanIcon,
  ShieldCheckIcon,
  UserPlusIcon,
  WalletIcon,
} from './ExploreIcons';

/**
 * The Account profile, drawn to the phone layout.
 *
 * This is the signed-in account, so it does not offer Follow. Deactivate
 * opens the pause sheet. Follower and following counts are this account's
 * own. Invite and credit counts are the account's own.
 */

type Props = {
  username: string;
  displayName: string;
  email: string;
  address: string;
  invites: number;
  credits: number;
  emailPanel: ReactNode;
  usernamePanel: ReactNode;
  namePanel: ReactNode;
  /** Under the Flizy wallet address: the visitor's own connected wallet and its deposit. */
  ownWallet?: ReactNode;
  onEmail: () => void;
  onUsername: () => void;
  onName: () => void;
  onWallet: () => void;
  onSecurity: () => void;
  onSoon: (what: string) => void;
  onOpen: (id: string) => void;
  onDeactivate: () => void;
  /** Same sign-out as Security, also offered from More so it is easy to find. */
  onSignOut: () => void;
};

const TAGS: MessageKey[] = ['acct.prof.tag.wallet', 'acct.prof.tag.social', 'acct.prof.tag.payments', 'acct.prof.tag.onchain', 'acct.prof.tag.global'];

/** The tools under "...", by slide id. */
const MORE_TOOLS: Array<[string, MessageKey]> = [
  ['country', 'acct.tab.country'],
  ['chat', 'acct.tab.chat'],
  ['platforms', 'acct.tab.platforms'],
  ['trusted', 'acct.prof.trustedWallets'],
  ['pin', 'acct.tab.pin'],
  ['limits', 'acct.prof.dailyLimit'],
  ['security', 'acct.tab.security'],
];

function Mark({ children }: { children: ReactNode }) {
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-[#3a3424] bg-[#1c1812] text-[#f7d047]">
      {children}
    </span>
  );
}

function Card({
  icon,
  title,
  hint,
  extra,
  dropdown = false,
  children,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  extra?: ReactNode;
  /** Closed until the header is opened. Account Information stays expanded. */
  dropdown?: boolean;
  children: ReactNode;
}) {
  if (dropdown) {
    return (
      <details className="group rounded-[16px] border border-[#2a2b30] bg-[#101012]">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-start gap-3 px-3.5 py-3.5 text-left [&::-webkit-details-marker]:hidden">
          <Mark>{icon}</Mark>
          <span className="min-w-0 flex-1 pt-0.5">
            <span className="block font-sans text-[15px] font-semibold leading-tight text-white">{title}</span>
            <span className="mt-0.5 block font-sans text-[12px] leading-snug text-[#8d867c]">{hint}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 pt-0.5">
            {extra}
            <ChevronDownIcon size={16} className="text-[#8d867c] transition-transform group-open:rotate-180" />
          </span>
        </summary>
        {children}
      </details>
    );
  }
  return (
    <section className="rounded-[16px] border border-[#2a2b30] bg-[#101012]">
      <div className="flex items-start gap-3 px-3.5 pb-2 pt-3.5">
        <Mark>{icon}</Mark>
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 className="font-sans text-[15px] font-semibold leading-tight text-white">{title}</h2>
          <p className="mt-0.5 font-sans text-[12px] leading-snug text-[#8d867c]">{hint}</p>
        </div>
        {extra}
      </div>
      {children}
    </section>
  );
}

function Row({
  icon,
  label,
  value,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[44px] w-full items-center gap-3 border-t border-[#26262a] px-3.5 py-2 text-left"
    >
      <span className="text-[#c8c2b8]">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-sans text-[13px] text-[#f3f1ec]">{label}</span>
      {value ? (
        <span className="max-w-[48%] truncate text-right font-sans text-[12px] text-[#b7b1a8]">{value}</span>
      ) : null}
      <ChevronRightIcon size={16} className="shrink-0 text-[#6f6a62]" />
    </button>
  );
}

/** A saved profile switch. Disabled until the account's own follow row has loaded. */
function FlagSwitch({
  on,
  label,
  icon,
  disabled,
  onClick,
}: {
  on: boolean | null;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  const pressed = on === true;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || on == null}
      aria-pressed={on == null ? undefined : pressed}
      className="hit-y-44 flex min-h-[44px] w-full items-center gap-3 border-t border-[#26262a] px-3.5 py-2 text-left disabled:opacity-60"
    >
      <span className="text-[#c8c2b8]">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-sans text-[13px] text-[#f3f1ec]">{label}</span>
      <span
        className={`relative h-[22px] w-[40px] shrink-0 rounded-full ${pressed ? 'bg-[#f7d047]' : 'bg-[#3a3a3e]'}`}
        aria-hidden
      >
        <span
          className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white ${pressed ? 'left-[20px]' : 'left-[2px]'}`}
        />
      </span>
    </button>
  );
}

/**
 * "Show username on Scan". Off, Scan never shows the @username: payments to
 * this account show its short wallet address, and its own payments show only
 * how they travelled.
 */
function ScanUsernameToggle({
  on,
  disabled,
  onClick,
}: {
  on: boolean | null;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on === true}
      disabled={disabled || on == null}
      onClick={onClick}
      className="hit-y-44 flex min-h-[44px] w-full items-center gap-3 border-t border-[#26262a] px-3.5 py-2 text-left disabled:opacity-60"
    >
      <span className="text-[#c8c2b8]">
        <ScanIcon size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-sans text-[13px] text-[#f3f1ec]">{t('acct.prof.scanTitle')}</span>
        <span className="block font-sans text-[11.5px] leading-[16px] text-[#8f8a82]">
          {t(on === null ? 'common.loading' : on ? 'acct.prof.scanOn' : 'acct.prof.scanOff')}
        </span>
      </span>
      <span className={`relative h-[22px] w-[40px] shrink-0 rounded-full ${on ? 'bg-[#f7d047]' : 'bg-[#3a3a3e]'}`} aria-hidden>
        <span className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white ${on ? 'left-[20px]' : 'left-[2px]'}`} />
      </span>
    </button>
  );
}

/**
 * "People who know my email can find me" (/api/account/email-findable). Off,
 * a chat send to your email is held as a claim and nobody can tell you are on
 * Flizy. On, a sender to one of your verified emails sees your @username and
 * can pay you directly.
 */
function EmailFindableToggle() {
  const { t } = useLocale();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  /** A server reason as written, or a key for one this screen words; worded at render. */
  const [error, setError] = useState<{ text: string } | { key: MessageKey } | null>(null);
  const errorText = error ? ('key' in error ? t(error.key) : error.text) : '';

  useEffect(() => {
    let live = true;
    // An unread setting stays unknown (and the switch disabled): showing "Off" could misstate who can find this account.
    fetch('/api/account/email-findable', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('read'))))
      .then((body) => live && setOn(body?.enabled === true))
      .catch(() => live && setError({ key: 'acct.prof.errSettingLoad' }));
    return () => {
      live = false;
    };
  }, []);

  async function flip() {
    if (on === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/account/email-findable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !on }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof body.error === 'string' ? { text: body.error } : { key: 'acct.prof.errSave' });
        return;
      }
      setOn(body.enabled === true);
    } catch {
      setError({ key: 'acct.prof.errSave' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={on === true}
        disabled={busy || on == null}
        onClick={() => void flip()}
        className="hit-y-44 flex min-h-[44px] w-full items-center gap-3 border-t border-[#26262a] px-3.5 py-2 text-left disabled:opacity-60"
      >
        <span className="text-[#c8c2b8]">
          <MailGlyph />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-sans text-[13px] text-[#f3f1ec]">{t('acct.prof.findTitle')}</span>
          <span className="block font-sans text-[11.5px] leading-[16px] text-[#8f8a82]">
            {t(on === null ? (error ? 'acct.prof.unavailable' : 'common.loading') : on ? 'acct.prof.findOn' : 'acct.prof.findOff')}
          </span>
        </span>
        <span className={`relative h-[22px] w-[40px] shrink-0 rounded-full ${on ? 'bg-[#f7d047]' : 'bg-[#3a3a3e]'}`} aria-hidden>
          <span className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white ${on ? 'left-[20px]' : 'left-[2px]'}`} />
        </span>
      </button>
      {error ? (
        <p className="m-0 px-3.5 pb-2 font-sans text-[11.5px] text-[#e0b070]" role="alert">
          {errorText}
        </p>
      ) : null}
    </>
  );
}

function CopyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <rect x="9" y="9" width="11" height="11" rx="2" strokeWidth="1.7" />
      <path d="M5 15V5h10" strokeWidth="1.7" />
    </svg>
  );
}

type OwnSocial = {
  followers: number;
  following: number;
  profilePublic: boolean;
  showSocial: boolean;
  showStats: boolean;
  showActivity: boolean;
  showWallet: boolean;
  showPortfolio: boolean;
  showUsername: boolean;
};

type SocialPatch = {
  profilePublic?: boolean;
  showSocial?: boolean;
  showStats?: boolean;
  showActivity?: boolean;
  showWallet?: boolean;
  showPortfolio?: boolean;
  showUsername?: boolean;
};

function useOwnSocial() {
  const { t } = useLocale();
  const [social, setSocial] = useState<OwnSocial | null>(null);
  /** A server reason as written, or a key for one this screen words; worded at render. */
  const [failure, setFailure] = useState<{ text: string } | { key: MessageKey } | null>(null);
  const error = failure ? ('key' in failure ? t(failure.key) : failure.text) : '';
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 30000);
    fetch('/api/follow', { signal: abort.signal })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!live) return;
        if (res.ok && typeof data.followers === 'number' && typeof data.following === 'number') {
          setSocial(readSocial(data));
        } else setFailure(typeof data.error === 'string' ? { text: data.error } : { key: 'acct.prof.errFollows' });
      })
      .catch(() => {
        if (live) setFailure({ key: 'acct.prof.errFollows' });
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      live = false;
      window.clearTimeout(timer);
      abort.abort();
    };
  }, []);

  async function setFlag(patch: SocialPatch) {
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch('/api/follow', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.followers !== 'number' || typeof data.following !== 'number') {
        setFailure(typeof data.error === 'string' ? { text: data.error } : { key: 'acct.prof.errSave' });
        return;
      }
      setSocial(readSocial(data));
    } catch {
      setFailure({ key: 'acct.prof.errSave' });
    } finally {
      setBusy(false);
    }
  }

  return { social, error, busy, setFlag };
}

function readSocial(data: {
  followers: number;
  following: number;
  profilePublic?: boolean;
  showSocial?: boolean;
  showStats?: boolean;
  showActivity?: boolean;
  showWallet?: boolean;
  showPortfolio?: boolean;
  showUsername?: boolean;
}): OwnSocial {
  return {
    followers: data.followers,
    following: data.following,
    profilePublic: data.profilePublic !== false,
    showSocial: data.showSocial !== false,
    showStats: data.showStats !== false,
    showActivity: data.showActivity === true,
    showWallet: data.showWallet === true,
    showPortfolio: data.showPortfolio === true,
    showUsername: data.showUsername === true,
  };
}

function VisibilityChoice({
  value,
  disabled,
  onPick,
}: {
  value: '' | 'Public' | 'Private';
  disabled: boolean;
  onPick: (mode: 'public' | 'private') => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const word = (mode: 'Public' | 'Private') => t(mode === 'Public' ? 'acct.prof.public' : 'acct.prof.private');
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled || !value}
        onClick={() => setOpen((next) => !next)}
        className="hit-y-44 flex min-h-[44px] w-full items-center gap-3 border-t border-[#26262a] px-3.5 py-2 text-left disabled:opacity-60"
      >
        <span className="text-[#c8c2b8]">
          <GlobeIcon size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-sans text-[13px] text-[#f3f1ec]">{t('acct.prof.visibility')}</span>
          <span className="block font-sans text-[11.5px] leading-[16px] text-[#8f8a82]">{t('acct.prof.visibilityHint')}</span>
        </span>
        <span className="max-w-[40%] truncate text-right font-sans text-[12px] text-[#b7b1a8]">{value ? word(value) : t('common.loading')}</span>
        <ChevronDownIcon size={16} className={`shrink-0 text-[#6f6a62] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && value ? (
        <div className="grid gap-1 px-3.5 pb-3">
          {(['public', 'private'] as const).map((mode) => {
            const label = mode === 'public' ? 'Public' : 'Private';
            const selected = value === label;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setOpen(false);
                  if (!selected) onPick(mode);
                }}
                className="flex min-h-[44px] items-center justify-between rounded-[10px] border border-[#26262a] bg-[#141416] px-3 text-left font-sans text-[13px] text-[#f3f1ec]"
              >
                <span>{word(label)}</span>
                {selected ? <span className="font-sans text-[12px] text-sun">{t('acct.prof.current')}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function AccountProfile({
  username,
  displayName,
  email,
  address,
  invites,
  credits,
  emailPanel,
  usernamePanel,
  namePanel,
  ownWallet,
  onEmail,
  onUsername,
  onName,
  onWallet,
  onSecurity,
  onSoon,
  onOpen,
  onDeactivate,
  onSignOut,
}: Props) {
  const { t } = useLocale();
  const stats = useAccountStats();
  const socialState = useOwnSocial();
  const social = socialState.social;
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  // "Find people" opens the people directory, which is paused with follows (web/lib/features.ts).
  const { follows: followsOn } = useFeatures();
  const silkId = useId().replace(/:/g, '');
  const handle = username ? `@${username}` : t('acct.prof.setUsername');
  const short = address && address.length >= 12 ? `${address.slice(0, 6)}...${address.slice(-4)}` : address;
  const mid =
    address && address.length >= 22 ? `${address.slice(0, 14)}...${address.slice(-8)}` : short;

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      onSoon(t('acct.prof.copy'));
    }
  }

  return (
    <div className="space-y-3">
      <section className="relative rounded-[18px] border border-[#3a3424] bg-[#100e0b]">
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[18px]" aria-hidden>
          <div className="absolute inset-y-0 right-0 w-[62%] bg-[radial-gradient(90%_80%_at_72%_42%,rgba(255,226,140,0.55),rgba(247,208,71,0.16)_46%,transparent_72%)]" />
          <svg className="absolute inset-y-0 right-0 h-full w-[64%]" viewBox="0 0 260 200" preserveAspectRatio="xMaxYMid slice" fill="none">
            <defs>
              <linearGradient id={`${silkId}-stroke`} x1="0" y1="0" x2="1" y2="0.2">
                <stop offset="0%" stopColor="#f7d047" stopOpacity="0" />
                <stop offset="28%" stopColor="#fff1c2" stopOpacity="0.95" />
                <stop offset="62%" stopColor="#f7d047" stopOpacity="0.7" />
                <stop offset="100%" stopColor="#f7d047" stopOpacity="0.05" />
              </linearGradient>
              <filter id={`${silkId}-blur`} x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="1.15" />
              </filter>
            </defs>
            <g filter={`url(#${silkId}-blur)`} stroke={`url(#${silkId}-stroke)`} strokeLinecap="round">
              <path d="M-30 42c52-30 98-6 140 10 36 14 72 6 140-26" strokeWidth="1.4" />
              <path d="M-40 74c60-42 112-10 158 12 40 18 78 4 150-34" strokeWidth="2.6" />
              <path d="M-16 108c54-36 108-6 150 12 38 16 74 2 140-28" strokeWidth="1.5" />
              <path d="M8 142c48-26 100 0 138 12 34 10 70 0 120-20" strokeWidth="1.1" />
            </g>
          </svg>
        </div>

        <div className="relative px-3.5 pb-3.5 pt-3.5">
          <div className="flex items-start gap-3">
            <div className="relative h-[72px] w-[72px] shrink-0">
              <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-[2px] border-[#f7d047] bg-[#14120e] font-sans text-[32px] font-bold text-[#f7d047]">
                {(username || displayName || 'F').slice(0, 1).toUpperCase()}
              </span>
              <button
                type="button"
                onClick={onUsername}
                aria-label={t('acct.prof.changeUsername')}
                className="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border border-[#3a3a3e] bg-[#2a2a2e] text-[#f3f1ec]"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
                  <path strokeWidth="1.8" d="M4 20h4l10-10-4-4L4 16z" />
                  <path strokeWidth="1.8" d="M13 7l4 4" />
                </svg>
              </button>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 pt-0.5">
                  <p className="flex items-center gap-1.5 font-sans text-[18px] font-bold leading-none text-white">
                    {username ? (
                      <Link href={`/u/${username}`} className="truncate text-white no-underline">
                        {handle}
                      </Link>
                    ) : (
                      <span className="truncate">{handle}</span>
                    )}
                    {username ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" className="shrink-0 text-[#f7d047]" aria-hidden>
                        <circle cx="12" cy="12" r="9" fill="currentColor" />
                        <path d="M8 12.2l2.4 2.4L16.2 9" fill="none" stroke="#1a1405" strokeWidth="2" />
                      </svg>
                    ) : null}
                  </p>
                  {displayName ? (
                    <p className="mt-1 truncate font-sans text-[12px] text-[#c8c2b8]">{displayName}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onSoon(t('acct.prof.changeBanner'))}
                  className="hit-y-44 inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] border border-[#5a5138] bg-[#16130e]/75 px-2.5 font-sans text-[11px] font-medium text-[#f3ead2]"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
                    <path strokeWidth="1.7" d="M4 8.5h3l1.4-2h7.2L17 8.5h3v10H4z" />
                    <circle cx="12" cy="13" r="2.6" strokeWidth="1.7" />
                  </svg>
                  {t('acct.prof.changeBanner')}
                </button>
              </div>
              {address ? (
                <button
                  type="button"
                  onClick={() => void copyAddress()}
                  className="hit-y-44 mt-2 inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[#2e2e32] bg-[#0c0c0e]/80 px-2 font-mono text-[11px] text-[#d9d4cc]"
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#2e2e2e] bg-[#161616] text-[#e6e6e6]">
                    <EthDiamondIcon size={10} />
                  </span>
                  <span className="whitespace-nowrap">{copied ? t('acct.copied') : short}</span>
                  <CopyGlyph />
                </button>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-1">
            <div className="flex min-w-0 flex-1 flex-nowrap gap-[3px]">
              {TAGS.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-[#3a3a3e] px-1 py-[3px] font-sans text-[9px] leading-none text-[#d5d0c8] sm:px-1.5 sm:text-[10px]"
                >
                  {t(tag)}
                </span>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={t('acct.prof.moreTools')}
                aria-expanded={more}
                onClick={() => setMore((open) => !open)}
                className="hit-44 flex h-7 w-7 items-center justify-center rounded-[10px] border border-[#3a3a3e] bg-[#161616] text-[#f3f1ec]"
              >
                <span className="font-sans text-[16px] leading-none tracking-widest">...</span>
              </button>
            </div>
          </div>
          {more ? (
            <div className="relative z-20 mt-2 rounded-[12px] border border-[#3a3424] bg-[#16130e] p-1">
              {MORE_TOOLS.map(([id, key]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setMore(false);
                    onOpen(id);
                  }}
                  className="flex min-h-[44px] w-full items-center rounded-[8px] px-3 text-left font-sans text-[13px] text-[#f3f1ec] hover:bg-[#241f16]"
                >
                  {t(key)}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setMore(false);
                  onSignOut();
                }}
                className="mt-1 flex min-h-[44px] w-full items-center rounded-[8px] border-t border-[#3a3424] px-3 text-left font-sans text-[13px] text-[#f0a3a3] hover:bg-[#241f16]"
              >
                {t('acct.sec.signOut')}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      <section
        className={`grid ${followsOn ? 'grid-cols-4' : 'grid-cols-2'} divide-x divide-[#2a2b30] rounded-[14px] border border-[#2a2b30] bg-[#101012] px-1 py-2.5`}
      >
        <Stat icon={<ChartLineIcon size={14} />} value={stats ? volumeText(stats.volumeEth) : '-'} label={t('acct.prof.totalVolume')} />
        <Stat icon={<SwapGlyph />} value={stats ? String(stats.swaps) : '-'} label={t('acct.prof.swaps')} />
        {/* Follow counts show only while follows is on (web/lib/features.ts). */}
        {followsOn ? (
          <>
            <Stat
              icon={<PeopleIcon size={14} />}
              value={social ? String(social.followers) : '-'}
              label={t('acct.prof.followers')}
              href={username ? `/u/${username}?list=followers` : undefined}
            />
            <Stat
              icon={<PersonIcon size={14} />}
              value={social ? String(social.following) : '-'}
              label={t('acct.prof.following')}
              href={username ? `/u/${username}?list=following` : undefined}
            />
          </>
        ) : null}
      </section>

      <Card
        icon={<PersonIcon size={16} />}
        title={t('acct.prof.infoTitle')}
        hint={t('acct.prof.infoHint')}
        extra={
          <button
            type="button"
            onClick={onName}
            className="hit-y-44 inline-flex h-8 items-center rounded-[10px] border border-[#f7d047] px-3 font-sans text-[12px] font-semibold text-[#f7d047]"
          >
            {t('acct.prof.edit')}
          </button>
        }
      >
        <Row icon={<MailGlyph />} label={t('acct.prof.email')} value={email || t('acct.prof.notSet')} onClick={onEmail} />
        <Row icon={<AtGlyph />} label={t('acct.prof.username')} value={username ? `@${username}` : t('acct.prof.notSet')} onClick={onUsername} />
        <Row icon={<PersonIcon size={16} />} label={t('acct.prof.displayName')} value={displayName || t('acct.prof.notSet')} onClick={onName} />
        <Row icon={<FileGlyph />} label={t('acct.prof.bio')} value={t('acct.prof.notSet')} onClick={() => onSoon(t('acct.prof.bio'))} />
        {emailPanel || usernamePanel || namePanel ? (
          <div className="border-t border-[#26262a] px-3.5 py-3">{emailPanel || usernamePanel || namePanel}</div>
        ) : null}
      </Card>

      <AccountBackground />

      <Card
        dropdown
        icon={<WalletIcon size={16} />}
        title={t('acct.prof.walletTitle')}
        hint={t('acct.prof.walletHint')}
        extra={
          <span className="rounded-full border border-[#1f6b45] bg-[#123224] px-2 py-1 font-sans text-[10px] font-semibold text-[#3ddc84]">
            {t('acct.prof.primary')}
          </span>
        }
      >
        <div className="flex min-h-[52px] w-full items-center gap-2.5 border-t border-[#26262a] px-3.5 py-2">
          <button type="button" onClick={onWallet} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#2e2e2e] bg-[#161616] text-[#e6e6e6]">
              <EthDiamondIcon size={14} />
            </span>
            <span className="whitespace-nowrap font-mono text-[11px] text-[#f3f1ec] sm:hidden">
              {address ? `${address.slice(0, 8)}...${address.slice(-4)}` : t('acct.prof.notSet')}
            </span>
            <span className="hidden whitespace-nowrap font-mono text-[12px] text-[#f3f1ec] sm:inline">
              {mid || t('acct.prof.notSet')}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void copyAddress()}
            aria-label={copied ? t('acct.copied') : t('acct.prof.copyAddress')}
            className="hit-44 inline-flex text-[#b7b1a8]"
          >
            <CopyGlyph />
          </button>
          <button type="button" onClick={onWallet} className="inline-flex shrink-0 items-center gap-1 font-sans text-[11px] text-[#b7b1a8]">
            GIWA · Ethereum
            <ChevronRightIcon size={16} className="text-[#6f6a62]" />
          </button>
        </div>
        {ownWallet}
      </Card>

      <Card
        dropdown
        icon={<BarsGlyph />}
        title={t('acct.prof.statsTitle')}
        hint={t(followsOn ? 'acct.prof.statsHintFollows' : 'acct.prof.statsHint')}
      >
        {/* Followers and Following, like Find people below, show only while follows is on. */}
        <div className={`grid ${followsOn ? 'grid-cols-4' : 'grid-cols-2'} gap-1.5 border-t border-[#26262a] px-3 py-3`}>
          <Mini icon={<UserPlusIcon size={14} />} value={String(invites)} label={t('acct.prof.invites')} />
          <Mini icon={<CoinsGlyph />} value={String(credits)} label={t('acct.prof.credits')} />
          {followsOn ? (
            <>
              <Mini
                icon={<PeopleIcon size={14} />}
                value={social ? String(social.followers) : '-'}
                label={t('acct.prof.followers')}
                href={username ? `/u/${username}?list=followers` : undefined}
              />
              <Mini
                icon={<PersonIcon size={14} />}
                value={social ? String(social.following) : '-'}
                label={t('acct.prof.following')}
                href={username ? `/u/${username}?list=following` : undefined}
              />
            </>
          ) : null}
        </div>
        {followsOn ? (
          <Link href="/people" className="flex min-h-[44px] items-center gap-3 border-t border-[#26262a] px-3.5 py-2 no-underline">
            <span className="text-[#c8c2b8]">
              <PeopleIcon size={16} />
            </span>
            <span className="min-w-0 flex-1 font-sans text-[13px] text-[#f3f1ec]">{t('acct.prof.findPeople')}</span>
            <ChevronRightIcon size={16} className="shrink-0 text-[#6f6a62]" />
          </Link>
        ) : null}
      </Card>

      <Card dropdown icon={<EyeIcon size={16} />} title={t('acct.prof.privacyTitle')} hint={t('acct.prof.privacyHint')}>
        <VisibilityChoice
          value={social ? (social.profilePublic ? 'Public' : 'Private') : ''}
          disabled={socialState.busy || !social}
          onPick={(mode) => void socialState.setFlag({ profilePublic: mode === 'public' })}
        />
        <ScanUsernameToggle
          on={social ? social.showUsername : null}
          disabled={socialState.busy || !social}
          onClick={() => void socialState.setFlag({ showUsername: !(social && social.showUsername) })}
        />
        <EmailFindableToggle />
        <FlagSwitch
          on={social ? social.showStats : null}
          disabled={socialState.busy || !social}
          icon={<ChartLineIcon size={16} />}
          label={t('acct.prof.showStats')}
          onClick={() => void socialState.setFlag({ showStats: !(social && social.showStats) })}
        />
        <FlagSwitch
          on={social ? social.showSocial : null}
          disabled={socialState.busy || !social}
          icon={<PeopleIcon size={16} />}
          label={t('acct.prof.showSocial')}
          onClick={() => void socialState.setFlag({ showSocial: !(social && social.showSocial) })}
        />
        <FlagSwitch
          on={social ? social.showActivity : null}
          disabled={socialState.busy || !social}
          icon={<BarsGlyph />}
          label={t('acct.prof.showActivity')}
          onClick={() => void socialState.setFlag({ showActivity: !(social && social.showActivity) })}
        />
        <FlagSwitch
          on={social ? social.showWallet : null}
          disabled={socialState.busy || !social}
          icon={<WalletIcon size={16} />}
          label={t('acct.prof.showWallet')}
          onClick={() => void socialState.setFlag({ showWallet: !(social && social.showWallet) })}
        />
        <FlagSwitch
          on={social ? social.showPortfolio : null}
          disabled={socialState.busy || !social}
          icon={<PieGlyph />}
          label={t('acct.prof.showPortfolio')}
          onClick={() => void socialState.setFlag({ showPortfolio: !(social && social.showPortfolio) })}
        />
        {socialState.error ? <p className="m-0 px-3.5 py-2 font-sans text-[11.5px] text-[#e0b070]">{socialState.error}</p> : null}
      </Card>

      <Card dropdown icon={<ShieldCheckIcon size={16} />} title={t('acct.tab.security')} hint={t('acct.prof.securityHint')}>
        <Row icon={<LockIcon size={16} />} label={t('acct.pw.title')} onClick={onSecurity} />
        <Row icon={<DevicesGlyph />} label={t('acct.prof.connectedDevices')} value="-" onClick={() => onSoon(t('acct.prof.connectedDevices'))} />
        <Row icon={<ShieldCheckIcon size={16} />} label={t('acct.prof.twoFactor')} value={t('acct.prof.notEnabled')} onClick={() => onSoon(t('acct.prof.twoFactor'))} />
      </Card>

      <button
        type="button"
        onClick={onDeactivate}
        className="flex min-h-[64px] w-full items-center gap-3 rounded-[16px] border border-[#2a2b30] bg-[#101012] px-3.5 py-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-sans text-[14px] font-semibold text-[#f3f1ec]">{t('acct.prof.deactivate')}</span>
          <span className="mt-0.5 block font-sans text-[12px] text-[#8d867c]">{t('acct.prof.deactivateText')}</span>
        </span>
        <ChevronRightIcon size={16} className="shrink-0 text-[#8d867c]" />
      </button>
    </div>
  );
}

/** ETH moved, short enough for a stat tile. */
function volumeText(eth: number): string {
  if (!(eth > 0)) return '0';
  if (eth < 0.001) return '<0.001';
  return eth.toLocaleString('en-US', { maximumFractionDigits: eth < 1 ? 3 : 2 });
}

/** Swaps and ETH volume from /api/account/stats; null until read, and on failure. */
function useAccountStats(): { swaps: number; volumeEth: number } | null {
  const [stats, setStats] = useState<{ swaps: number; volumeEth: number } | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/account/stats')
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (live && res.ok && typeof body.swaps === 'number' && typeof body.volumeEth === 'number') setStats(body);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return stats;
}

function Stat({
  icon,
  value,
  label,
  note,
  href,
}: {
  icon: ReactNode;
  value: string;
  label: string;
  note?: ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <p className="flex items-center justify-center gap-1 font-sans text-[15px] font-bold leading-none text-white">
        <span className="text-[#f7d047]">{icon}</span>
        {value}
      </p>
      <p className="mt-1 flex items-center justify-center gap-0.5 whitespace-nowrap font-sans text-[8px] leading-none text-[#8d867c]">
        <span>{label}</span>
        {note}
      </p>
    </>
  );
  if (!href) return <div className="min-w-0 px-1 text-center">{body}</div>;
  return (
    <Link href={href} className="flex min-h-[44px] min-w-0 flex-col items-center justify-center px-1 text-center text-white no-underline">
      {body}
    </Link>
  );
}

function Mini({ icon, value, label, href }: { icon: ReactNode; value: string; label: string; href?: string }) {
  const body = (
    <>
      <p className="flex items-center gap-1 font-sans text-[13px] font-bold text-[#f7d047]">
        {icon}
        <span className="text-white">{value}</span>
      </p>
      <p className="mt-0.5 flex items-center justify-between gap-1 font-sans text-[9px] text-[#8d867c]">
        <span className="truncate">{label}</span>
        <ChevronRightIcon size={12} />
      </p>
    </>
  );
  const box = 'min-w-0 rounded-[12px] border border-[#2a2b30] bg-[#0c0c0e] px-1.5 py-2 text-white';
  if (!href) return <div className={box}>{body}</div>;
  return (
    <Link href={href} className={`flex min-h-[44px] flex-col justify-center no-underline ${box}`}>
      {body}
    </Link>
  );
}

function MailGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" strokeWidth="1.7" />
      <path d="M4 7l8 6 8-6" strokeWidth="1.7" />
    </svg>
  );
}

function AtGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <circle cx="12" cy="12" r="3.2" strokeWidth="1.7" />
      <path d="M15.2 12v1.4a2 2 0 0 0 4 0V12a7.2 7.2 0 1 0-2.8 5.7" strokeWidth="1.7" />
    </svg>
  );
}

function FileGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <path d="M7 3.5h7l4 4V20.5H7z" strokeWidth="1.7" />
      <path d="M14 3.5V8h4.5M9 12.5h6M9 16h6" strokeWidth="1.7" />
    </svg>
  );
}

function BarsGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <path d="M5 19V10M12 19V5M19 19v-7" strokeWidth="1.8" />
    </svg>
  );
}

function SwapGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <path d="M7 7h11l-3-3M17 17H6l3 3" strokeWidth="1.8" />
    </svg>
  );
}

function CoinsGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <ellipse cx="12" cy="7" rx="7" ry="3" strokeWidth="1.6" />
      <path d="M5 7v4c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 11v4c0 1.7 3.1 3 7 3s7-1.3 7-3v-4" strokeWidth="1.6" />
    </svg>
  );
}

function DevicesGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <rect x="3.5" y="7" width="8" height="13" rx="1.6" strokeWidth="1.6" />
      <rect x="12" y="4" width="8.5" height="13" rx="1.6" strokeWidth="1.6" />
      <path d="M15.2 14.5h2" strokeWidth="1.6" />
    </svg>
  );
}

function PieGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <circle cx="12" cy="12" r="8" strokeWidth="1.7" />
      <path d="M12 12V4.2" strokeWidth="1.7" />
      <path d="M12 12l6.2 3.6" strokeWidth="1.7" />
    </svg>
  );
}




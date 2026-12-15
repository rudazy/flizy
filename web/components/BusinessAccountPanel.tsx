'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BUSINESS_FEE_SUMMARY, BUSINESS_TERM_HEADINGS } from '../lib/businessTerms.ts';
import { ClockIcon, LayersIcon, PeopleIcon, PercentIcon, PowerIcon, StoreIcon } from './ExploreIcons';
import { useLocale } from './LocaleProvider';
import { DATE_LOCALE, type LocaleCode } from '../lib/locale';
import { hasOwnText, type MessageKey } from '../lib/i18n/messages';
import { BUSINESS_TERMS_TRANSLATED } from '../lib/i18n/business';
import { BUSINESS_CATEGORIES, CONTACT_MAX, DESCRIPTION_MAX, LOGO_MAX_BYTES, NAME_MAX, type BusinessProfile, type ProfileProblem } from '../lib/businessProfileFields';

type BusinessView = {
  isBusiness: boolean;
  since: string | null;
  terms: { version: string; lines: string[] };
  profile?: BusinessProfile;
};

function day(iso: string | null, locale: LocaleCode): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(DATE_LOCALE[locale], { day: 'numeric', month: 'short', year: 'numeric' });
}

/** One icon per terms line, in the order of BUSINESS_TERMS. */
const TERM_ICONS: ReactNode[] = [
  <PercentIcon key="fee" size={20} />,
  <PeopleIcon key="customers" size={20} />,
  <LayersIcon key="applies" size={20} />,
  <ClockIcon key="history" size={20} />,
  <PowerIcon key="off" size={20} />,
  <LayersIcon key="testnet" size={20} />,
];

const CARD = 'rounded-[10px] border border-chrome-line bg-[#0e0e0f]';

/**
 * Account > Business: what Business costs, the business terms in plain words,
 * and the switch (/api/account/business). Turning it on needs the terms
 * accepted; turning it off is asked once more, then done.
 *
 * In another UI language the terms are shown translated only when this exact
 * version is (lib/i18n/business.ts), with a note that the English applies and
 * the English a tap away. Otherwise they are shown in English.
 */
export function BusinessAccountPanel() {
  const { t, locale } = useLocale();
  // Read inside the first load without making a language change fetch again.
  const tRef = useRef(t);
  tRef.current = t;
  const [view, setView] = useState<BusinessView | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    fetch('/api/account/business', { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!live) return;
        if (!res.ok) setMsg(body.error || tRef.current('business.errLoad'));
        else setView(body);
      })
      .catch(() => live && setMsg(tRef.current('business.errLoad')));
    return () => {
      live = false;
    };
  }, []);

  async function save(on: boolean) {
    if (busy || !view) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch('/api/account/business', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(on ? { on: true, termsVersion: view.terms.version } : { on: false }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Changed terms come back with the current ones, to read again.
        if (body.terms) setView({ ...view, terms: body.terms });
        setAgreed(false);
        setMsg(body.error || t('business.errSave'));
        return;
      }
      setView(body);
      setAgreed(false);
      setConfirmOff(false);
    } catch {
      setMsg(t('business.errSave'));
    } finally {
      setBusy(false);
    }
  }

  const on = Boolean(view?.isBusiness);
  // Headings and icons name the lines only while they line up with them.
  const named = view ? view.terms.lines.length === BUSINESS_TERM_HEADINGS.length : false;
  // A translation only of the version it was written for; the English is what is agreed.
  const translated =
    Boolean(view && named && view.terms.version === BUSINESS_TERMS_TRANSLATED) && locale !== 'en' && hasOwnText(locale, 'business.term.1');
  const lines = view ? (translated ? view.terms.lines.map((_, i) => t(`business.term.${i + 1}` as MessageKey)) : view.terms.lines) : [];

  return (
    <section role="tabpanel" lang={locale} className="flex grow flex-col gap-4 font-sans md:grow-0">
      <div className="relative overflow-hidden rounded-[10px] border border-sun/25 bg-[linear-gradient(135deg,#16140d_0%,#0e0d0a_60%,#0b0a09_100%)] p-5">
        <span
          aria-hidden
          className="pointer-events-none absolute -right-[440px] -top-6 h-[560px] w-[560px] rounded-full border border-sun/45 shadow-[0_0_48px_rgba(247,208,71,0.16)]"
        />
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_88%_35%,rgba(247,208,71,0.10),transparent_55%)]" />
        <div className="relative">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.28em] text-sun">
            {t('business.kicker')}
            {on ? <span className="ml-2 rounded-[4px] border border-sun/40 bg-sun-wash px-2 py-0.5 text-[10px] tracking-normal">{t('business.on')}</span> : null}
          </p>
          <h2 className="m-0 mt-2 text-[22px] font-semibold leading-tight tracking-wide text-paper sm:text-[28px]">{t('business.title')}</h2>
        </div>
        <div className="relative flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="m-0 mt-2 text-sm leading-relaxed text-[#bdb6ab]">
              {t('business.intro')}
            </p>
            <div className="mt-4 grid max-w-[320px] grid-cols-2 rounded-[8px] border border-chrome-line bg-[#0d0c0a]">
              <div className="px-4 py-3">
                <p className="m-0 text-xs text-[#bdb6ab]">{t('ammora.flizyFee')}</p>
                <p className="m-0 mt-1 font-sans text-2xl font-semibold text-sun">{BUSINESS_FEE_SUMMARY.fee}</p>
              </div>
              <div className="border-l border-chrome-line px-4 py-3">
                <p className="m-0 text-xs text-[#bdb6ab]">{t('business.minFee')}</p>
                <p className="m-0 mt-1 font-sans text-2xl font-semibold text-paper">{BUSINESS_FEE_SUMMARY.minimum}</p>
              </div>
            </div>
          </div>
          <div
            aria-hidden
            className="flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-[18px] border border-sun/70 bg-[linear-gradient(145deg,#2a2410,#100e08)] text-sun shadow-[0_0_32px_rgba(247,208,71,0.28)] sm:h-[96px] sm:w-[96px]"
          >
            <StoreIcon size={40} strokeWidth={2} />
          </div>
        </div>
      </div>

      {!view ? (
        <div className={`${CARD} p-4`}>
          <p className="m-0 text-sm text-muted">{msg || t('common.loading')}</p>
        </div>
      ) : (
        <>
          <div className={`${CARD} p-4`}>
            <h3 className="m-0 font-sans text-lg font-semibold tracking-wide text-paper">{on ? t('business.yourTerms') : t('business.terms')}</h3>
            <ul className="m-0 mt-3 grid list-none divide-y divide-chrome-line border-t border-chrome-line p-0">
              {lines.map((line, i) => (
                <li key={line} className="flex items-start gap-4 py-3">
                  <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-sun/15 bg-sun-wash text-sun">
                    {named ? TERM_ICONS[i] : <span className="h-1.5 w-1.5 rounded-full bg-sun" />}
                  </span>
                  <span className="min-w-0">
                    {named ? <span className="block text-sm font-semibold text-paper">{t(`business.heading.${i + 1}` as MessageKey)}</span> : null}
                    <span className={`block text-[13px] leading-relaxed ${named ? 'text-[#bdb6ab]' : 'text-paper'}`}>{line}</span>
                  </span>
                </li>
              ))}
            </ul>
            {translated ? (
              <>
                <p className="m-0 mt-1 text-xs text-muted">{t('business.englishApplies')}</p>
                <details className="mt-2 text-xs text-muted">
                  <summary className="hit-y-44 cursor-pointer text-sun">{t('business.showEnglish')}</summary>
                  <ul lang="en" className="m-0 mt-2 grid list-disc gap-1 pl-5">
                    {view.terms.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </details>
              </>
            ) : null}
          </div>

          <div className={`${CARD} grid gap-4 p-4`}>
            {on ? (
              <>
                <p className="m-0 text-sm text-paper">{view.since ? t('business.isOnSince', { date: day(view.since, locale) }) : t('business.isOn')}</p>
                <a href="/dashboard/business" className="btn btn-primary w-full no-underline">
                  {t('business.openHub')}
                </a>
                {confirmOff ? (
                  <div className="grid gap-3">
                    <p className="m-0 text-sm text-paper">{t('business.offConfirm')}</p>
                    <div className="grid grid-cols-2 gap-3">
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirmOff(false)}>
                        {t('business.keepOn')}
                      </button>
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(false)}>
                        {busy ? t('account.backgroundSaving') : t('business.turnOff')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="btn btn-ghost w-full" disabled={busy} onClick={() => setConfirmOff(true)}>
                    {t('business.turnOffFull')}
                  </button>
                )}
              </>
            ) : (
              <>
                <label className="flex cursor-pointer items-center gap-3 text-sm text-paper">
                  <input
                    type="checkbox"
                    className="h-[20px] w-[20px] shrink-0 accent-sun"
                    checked={agreed}
                    disabled={busy}
                    onChange={(e) => setAgreed(e.target.checked)}
                  />
                  <span>{t('business.agree')}</span>
                </label>
                <button type="button" className="btn btn-primary w-full" disabled={busy || !agreed} onClick={() => void save(true)}>
                  {busy ? t('account.backgroundSaving') : t('business.turnOn')}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {view && on && view.profile ? <BusinessProfileCard initial={view.profile} /> : null}
      {view && msg ? <div className="alert alert-error text-sm">{msg}</div> : null}
    </section>
  );
}

/** A country code as a name in the reader's language, or the code where the browser has none. */
function countryName(code: string, locale: LocaleCode): string {
  try {
    return new Intl.DisplayNames([DATE_LOCALE[locale]], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}

const PROBLEM_KEY: Record<ProfileProblem, MessageKey> = {
  name: 'business.profile.errName',
  category: 'business.profile.errCategory',
  description: 'business.profile.errDescription',
  contact: 'business.profile.errContact',
  characters: 'business.profile.errCharacters',
};

/**
 * The business profile customers see: name, category, description, contact
 * and logo, saved to /api/account/business (PATCH) and
 * /api/account/business/logo. Country comes from Account > Country: the one
 * chosen there is shown, with a link to change it, or to set one when there is
 * none. Shown only while Business is on. The profile is never labelled
 * verified: Flizy does not check business details yet.
 */
function BusinessProfileCard({ initial }: { initial: BusinessProfile }) {
  const { t, locale } = useLocale();
  const [name, setName] = useState(initial.name || '');
  const [category, setCategory] = useState<string>(initial.category || '');
  const [description, setDescription] = useState(initial.description || '');
  const [contact, setContact] = useState(initial.contact || '');
  const [logoUrl, setLogoUrl] = useState<string | null>(initial.logoUrl);
  const [busy, setBusy] = useState<'' | 'save' | 'logo'>('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function save() {
    if (busy) return;
    setBusy('save');
    setNote(null);
    try {
      const res = await fetch('/api/account/business', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, category, description, contact }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        const p = body.profile as BusinessProfile | undefined;
        if (p) {
          setName(p.name || '');
          setCategory(p.category || '');
          setDescription(p.description || '');
          setContact(p.contact || '');
        }
        setNote({ ok: true, text: t('business.profile.saved') });
      } else if (res.status === 429) {
        setNote({ ok: false, text: t('business.profile.errLimit') });
      } else {
        const key = PROBLEM_KEY[body.problem as ProfileProblem];
        setNote({ ok: false, text: key ? t(key) : t('business.errSave') });
      }
    } catch {
      setNote({ ok: false, text: t('business.errSave') });
    } finally {
      setBusy('');
    }
  }

  async function sendLogo(file: File | null) {
    if (busy) return;
    setNote(null);
    if (file && file.size > LOGO_MAX_BYTES) {
      setNote({ ok: false, text: t('business.profile.errLogo') });
      return;
    }
    setBusy('logo');
    try {
      let res: Response;
      if (file) {
        const form = new FormData();
        form.append('file', file);
        res = await fetch('/api/account/business/logo', { method: 'POST', body: form });
      } else {
        res = await fetch('/api/account/business/logo', { method: 'DELETE' });
      }
      const body = await res.json().catch(() => ({}));
      if (res.ok) setLogoUrl(typeof body.logoUrl === 'string' ? body.logoUrl : null);
      else setNote({ ok: false, text: res.status === 429 ? t('business.profile.errLimit') : t('business.profile.errLogo') });
    } catch {
      setNote({ ok: false, text: t('business.profile.errLogo') });
    } finally {
      setBusy('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const field = 'input !rounded-[10px] !border-chrome-line !bg-[#131210] focus:!border-sun/60';
  const label = 'grid gap-2 text-sm font-semibold text-paper';
  return (
    <div className="overflow-hidden rounded-[16px] border border-chrome-line bg-[linear-gradient(170deg,#15130e,#0d0c0a)]">
      <div className="flex items-start gap-4 border-b border-chrome-line p-5">
        <span aria-hidden className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] border border-sun/40 bg-[#211b0c] text-sun">
          <StoreIcon size={24} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="m-0 font-sans text-lg font-semibold tracking-wide text-paper sm:text-xl">{t('business.profile.title')}</h3>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-[#bdb6ab]">{t('business.profile.intro')}</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-sun/40 bg-[#211b0c] px-3 py-1 text-xs text-paper">
          <span aria-hidden className="h-2 w-2 rounded-full bg-sun" />
          {t('business.profile.notVerified')}
        </span>
      </div>

      <div className="grid gap-5 p-5">
        <p className="m-0 -mt-1 text-xs text-muted">{t('business.profile.unverified')}</p>

        <div className="flex items-center gap-4">
          <div className="flex h-[88px] w-[88px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] border border-dashed border-[#4a4234] bg-[#131210] text-muted">
            {logoUrl ? (
              <img src={logoUrl} alt={t('business.profile.logoAlt')} className="h-full w-full object-cover" />
            ) : (
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <circle cx="9" cy="10" r="1.8" />
                <path d="m4 18 5-5 3.5 3.5L15 14l5 4.5" />
              </svg>
            )}
          </div>
          <div className="grid min-w-0 gap-1.5">
            <span className="text-sm font-semibold text-paper">{t('business.profile.logo')}</span>
            <span className="text-xs text-muted">{t('business.profile.logoNote')}</span>
            <div className="mt-1 flex flex-wrap gap-2">
              <label
                className={`inline-flex min-h-[44px] cursor-pointer items-center rounded-[10px] border border-sun/70 bg-[#1c170b] px-4 text-sm font-semibold text-sun transition-colors hover:bg-[#2a2210] ${busy ? 'pointer-events-none opacity-60' : ''}`}
              >
                {logoUrl ? t('business.profile.logoReplace') : t('business.profile.logoUpload')}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/webp,image/jpeg,image/png"
                  className="sr-only"
                  disabled={Boolean(busy)}
                  onChange={(e) => void sendLogo(e.target.files?.[0] || null)}
                />
              </label>
              {logoUrl ? (
                <button type="button" className="btn btn-ghost min-h-[44px] !px-4 text-sm" disabled={Boolean(busy)} onClick={() => void sendLogo(null)}>
                  {t('business.profile.logoRemove')}
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <label className={label}>
          {t('business.profile.name')}
          <input className={field} value={name} maxLength={NAME_MAX} placeholder={t('business.profile.namePh')} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={label}>
          {t('business.profile.category')}
          <select className={`${field} ${category ? '' : '!border-sun/50'}`} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('business.profile.categoryNone')}</option>
            {BUSINESS_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`business.category.${c}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t('business.profile.description')}
          <textarea
            className={`${field} min-h-[88px]`}
            value={description}
            maxLength={DESCRIPTION_MAX}
            placeholder={t('business.profile.descriptionPh')}
            onChange={(e) => setDescription(e.target.value)}
          />
          <span className="-mt-1 text-right text-xs font-normal text-muted" aria-live="polite">
            {description.length}/{DESCRIPTION_MAX}
          </span>
        </label>
        <label className={label}>
          {t('business.profile.contact')}
          <input className={field} value={contact} maxLength={CONTACT_MAX} placeholder={t('business.profile.contactPh')} onChange={(e) => setContact(e.target.value)} />
          <span className="text-xs font-normal text-muted">{t('business.profile.contactNote')}</span>
        </label>

        <div className="grid gap-2 text-sm">
          <span className="font-semibold text-paper">{t('business.profile.country')}</span>
          {initial.country ? (
            <div className="flex min-h-[48px] items-center gap-3 rounded-[10px] border border-chrome-line bg-[#131210] px-3">
              <span className="rounded-md border border-sun/40 bg-[#211b0c] px-2 py-0.5 font-mono text-xs font-semibold text-sun">{initial.country}</span>
              <span className="min-w-0 flex-1 truncate text-paper">{countryName(initial.country, locale)}</span>
              <a href="/dashboard/account?s=country" className="shrink-0 text-xs font-semibold text-sun no-underline hover:underline">
                {t('business.profile.countryChange')}
              </a>
            </div>
          ) : (
            <div className="flex min-h-[48px] flex-wrap items-center justify-between gap-3 rounded-[10px] border border-dashed border-sun/40 bg-[#131210] px-3 py-2">
              <span className="text-[#bdb6ab]">{t('business.profile.countryNone')}</span>
              <a
                href="/dashboard/account?s=country"
                className="inline-flex min-h-[40px] items-center rounded-[10px] border border-sun/70 bg-[#1c170b] px-4 text-xs font-semibold text-sun no-underline hover:bg-[#2a2210]"
              >
                {t('business.profile.countrySet')}
              </a>
            </div>
          )}
          <span className="text-xs text-muted">{t('business.profile.countryNote')}</span>
        </div>

        {note ? <div className={`alert text-sm ${note.ok ? 'alert-ok' : 'alert-error'}`}>{note.text}</div> : null}
        <button type="button" className="btn btn-primary min-h-[52px] w-full !rounded-[12px] text-base" disabled={Boolean(busy)} onClick={() => void save()}>
          {busy === 'save' ? t('business.profile.saving') : t('business.profile.save')}
        </button>
      </div>
    </div>
  );
}

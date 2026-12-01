'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { validatePassword } from '../lib/passwordPolicy';
import { HeroArt, PREF_CARD, PrefHero } from './AccountPrefs';
import { txPin } from '../lib/txPin';
import { ChevronDownIcon } from './ExploreIcons';
import { useLocale } from './LocaleProvider';
import { localPasswordError } from '../lib/i18n/accountWords';
import { DATE_LOCALE } from '../lib/locale';
import type { MessageKey } from '../lib/i18n/messages';
import {
  ChevronGlyph,
  FieldLabel,
  InfoNote,
  LockGlyph,
  PasswordSheet,
  PersonGlyph,
  SecretInput,
  ShieldGlyph,
} from './AccountConnections';

/**
 * Account PIN, Limits and Security slides. The page keeps the requests; these
 * draw them and check input before anything is sent.
 */

const PIN = /^\d{4,12}$/;

type T = (key: MessageKey, vars?: Record<string, string>) => string;

/** A sentence with a bold amount dropped into its {amount} slot. */
function withAmount(text: string, amount: string): ReactNode {
  const [before, after = ''] = text.split('{amount}');
  return (
    <>
      {before}
      <span className="font-semibold text-white">{amount}</span>
      {after}
    </>
  );
}

// ---------------------------------------------------------------------------
// PIN
// ---------------------------------------------------------------------------

export function PinPanel({
  hasPin,
  onSave,
  busy,
  lastError,
}: {
  hasPin: boolean;
  /** Save the PIN with the account password. True when it was saved. */
  onSave: (pin: string, password: string) => Promise<boolean>;
  busy: boolean;
  /** The page notice, shown in the sheet only after a refused try. */
  lastError: string;
}) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState('');
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const { t } = useLocale();

  function check() {
    if (!PIN.test(pin)) return t('acct.pin.errDigits');
    if (again !== pin) return t('acct.pin.errMatch');
    return '';
  }

  async function confirm(password: string) {
    setRefused(false);
    const ok = await onSave(pin, password);
    if (ok) {
      setAsking(false);
      setPin('');
      setAgain('');
    } else {
      setRefused(true);
    }
  }

  return (
    <section className={PREF_CARD}>
      <PrefHero
        icon={<LockGlyph />}
        eyebrow={t('acct.tab.security')}
        title={t(hasPin ? 'acct.pin.titleUpdate' : 'acct.pin.title')}
        accent="PIN"
        text={t(txPin.required ? 'acct.pin.textRequired' : 'acct.pin.textTestnet')}
        art={<HeroArt src="/account/pin-hero.webp" />}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const why = check();
          setProblem(why);
          if (!why) {
            setRefused(false);
            setAsking(true);
          }
        }}
        className="grid gap-4 px-4 pb-5 pt-2"
      >
        <div className="grid gap-4 rounded-[16px] border border-[#26262a] bg-[#0f0f10] p-4">
          <PinField label={t('acct.pin.new')} placeholder={t('acct.pin.newPh')} value={pin} onChange={(v) => { setPin(v); setProblem(''); }} />
          <PinField label={t('acct.pin.confirm')} placeholder={t('acct.pin.confirmPh')} value={again} onChange={(v) => { setAgain(v); setProblem(''); }} />
          {problem ? <p role="alert" className="m-0 font-sans text-[13px] text-[#f87171]">{problem}</p> : null}
        </div>

        <InfoNote tone="gold">{t('acct.pin.safety')}</InfoNote>

        <button
          type="submit"
          aria-haspopup="dialog"
          className="btn-sun relative flex h-[54px] w-full items-center justify-center rounded-[12px] font-sans text-[16px] font-semibold"
        >
          {t(hasPin ? 'acct.pin.update' : 'acct.pin.set')}
          <span className="absolute right-5" aria-hidden>
            <ArrowGlyph />
          </span>
        </button>
        {hasPin ? (
          <p className="m-0 text-center font-sans text-[12px] text-[#9a958c]">{t('acct.pin.hasPin')}</p>
        ) : null}
      </form>

      {asking ? (
        <PasswordSheet
          tone="gold"
          icon={<LockGlyph />}
          title={t(hasPin ? 'acct.pin.sheetUpdate' : 'acct.pin.sheetSet')}
          text={t('acct.pin.sheetText')}
          confirmLabel={t(hasPin ? 'acct.pin.update' : 'acct.pin.set')}
          busyLabel={t('acct.saving')}
          busy={busy}
          error={refused ? lastError : ''}
          onCancel={() => setAsking(false)}
          onConfirm={(pw) => void confirm(pw)}
        />
      ) : null}
    </section>
  );
}

function PinField({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  const { t } = useLocale();
  return (
    <div className="grid gap-2">
      <FieldLabel>{label}</FieldLabel>
      <label className="flex min-h-[54px] w-full items-center gap-3 rounded-[12px] border border-[#2e2e33] bg-[#0b0b0c] px-4 transition-colors focus-within:border-sun/70">
        <span className="text-[#d9d4ca]">
          <KeypadGlyph />
        </span>
        <input
          type={shown ? 'text' : 'password'}
          inputMode="numeric"
          autoComplete="new-password"
          maxLength={12}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
          aria-label={label}
          className="min-w-0 flex-1 bg-transparent font-mono text-[16px] tracking-[0.2em] text-white outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-[#6f6a62]"
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          aria-label={t(shown ? 'acct.pin.hide' : 'acct.pin.show', { label })}
          className="hit-44 flex h-[32px] w-[32px] items-center justify-center text-[#b7b1a8] hover:text-white"
        >
          <EyeGlyph off={shown} />
        </button>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export function LimitsPanel({
  current,
  onSave,
  busy,
  lastError,
}: {
  /** "0.5 ETH / UTC day" or "App default", in the reader's language. */
  current: string;
  /** Save the limit (null clears it) with the account password. True when saved. */
  onSave: (limit: number | null, password: string) => Promise<boolean>;
  busy: boolean;
  /** The page notice, shown in the sheet only after a refused try. */
  lastError: string;
}) {
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const [policy, setPolicy] = useState(false);
  const { t } = useLocale();
  /** The checked limit waiting for the password; undefined while no sheet is open. */
  const [pending, setPending] = useState<number | null | undefined>(undefined);
  const [refused, setRefused] = useState(false);

  async function confirm(password: string) {
    if (pending === undefined) return;
    setRefused(false);
    const ok = await onSave(pending, password);
    if (ok) {
      setPending(undefined);
      setValue('');
    } else {
      setRefused(true);
    }
  }
  const [amount, unit] = current.includes(' / ') ? current.split(' / ') : [current, ''];

  return (
    <section className={PREF_CARD}>
      <PrefHero
        icon={<BarsGlyph />}
        eyebrow={t('acct.lim.eyebrow')}
        title={t('acct.lim.title')}
        accent={t('acct.lim.accent')}
        text={t('acct.lim.text')}
        art={<HeroArt src="/account/limits-hero.webp" />}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const raw = value.trim();
          const limit = raw === '' ? null : Number(raw);
          if (raw !== '' && (!/^(\d+(\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(limit))) {
            setProblem(t('acct.lim.errNumber'));
            return;
          }
          setProblem('');
          setRefused(false);
          setPending(limit);
        }}
        className="grid gap-4 px-4 pb-5 pt-2"
      >
        <div className="rounded-[16px] border border-[#4a3d1c] bg-[radial-gradient(120%_140%_at_100%_0%,rgba(247,208,71,0.10),rgba(15,15,16,0)_60%),#12100b] p-4">
          <div className="flex items-center gap-4">
            <span className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-[12px] bg-[#2a2210] text-sun" aria-hidden>
              <WalletGlyph />
            </span>
            <div className="min-w-0 flex-1">
              <p className="m-0 font-sans text-[13px] text-[#b7b1a8]">{t('acct.lim.current')}</p>
              <p className="m-0 mt-0.5 font-sans text-[20px] font-bold text-white">
                {amount}
                {unit ? <span className="font-medium text-[#d9d4ca]"> / {unit}</span> : null}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPolicy((o) => !o)}
              aria-expanded={policy}
              className="h-[40px] shrink-0 rounded-[10px] border border-[#5a4a1f] px-4 font-sans text-[14px] font-medium text-sun hover:border-sun/70"
            >
              {t('acct.lim.policy')}
            </button>
          </div>
          {policy ? (
            <ul className="m-0 mt-4 grid list-none gap-1.5 border-t border-white/[0.06] p-0 pt-3 font-sans text-[13px] leading-[1.55] text-[#d9d4ca]">
              <li>{t('acct.lim.policy1')}</li>
              <li>{t('acct.lim.policy2')}</li>
              <li>{t('acct.lim.policy3')}</li>
              <li>{t('acct.lim.policy4')}</li>
            </ul>
          ) : null}
        </div>

        <div className="grid gap-2">
          <FieldLabel>{t('acct.lim.field')}</FieldLabel>
          <label className="flex min-h-[56px] w-full items-stretch overflow-hidden rounded-[12px] border border-[#2e2e33] bg-[#0d0d0e] transition-colors focus-within:border-sun/70">
            <span className="flex w-[56px] shrink-0 items-center justify-center border-r border-[#26262a] text-[#d9d4ca]" aria-hidden>
              <EthGlyph />
            </span>
            <input
              inputMode="decimal"
              placeholder={t('acct.lim.ph')}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setProblem('');
              }}
              aria-label={t('acct.lim.aria')}
              className="min-w-0 flex-1 bg-transparent px-4 font-sans text-[16px] text-white outline-none placeholder:text-[#6f6a62]"
            />
            <span className="flex shrink-0 items-center border-l border-[#26262a] px-4 font-sans text-[14px] text-[#b7b1a8]">ETH</span>
          </label>
          {problem ? (
            <p role="alert" className="m-0 font-sans text-[13px] text-[#f87171]">{problem}</p>
          ) : (
            <p className="m-0 flex items-center gap-2 font-sans text-[12.5px] text-[#9a958c]">
              <InfoGlyph /> {t('acct.lim.empty')}
            </p>
          )}
        </div>

        <button
          type="submit"
          aria-haspopup="dialog"
          className="btn-sun relative flex h-[54px] w-full items-center justify-center rounded-[12px] font-sans text-[16px] font-semibold"
        >
          {t('acct.lim.save')}
          <span className="absolute right-5" aria-hidden>
            <ArrowGlyph />
          </span>
        </button>
      </form>

      {pending !== undefined ? (
        <PasswordSheet
          tone="gold"
          icon={<BarsGlyph />}
          title={t('acct.lim.save')}
          text={
            pending === null
              ? t('acct.lim.removed')
              : pending === 0
                ? withAmount(t('acct.lim.zero'), '0 ETH')
                : withAmount(t('acct.lim.becomes'), `${pending} ETH`)
          }
          confirmLabel={t('acct.lim.saveShort')}
          busyLabel={t('acct.saving')}
          busy={busy}
          error={refused ? lastError : ''}
          onCancel={() => setPending(undefined)}
          onConfirm={(pw) => void confirm(pw)}
        />
      ) : null}
    </section>
  );
}

/**
 * Quick send: the most one ETH payment to someone already paid may be without
 * the PIN. Anything over it, a first payment, a token or an NFT asks for the
 * PIN. Capped at the app default for now.
 */
export function QuickSendPanel({
  setting,
  onSave,
  busy,
  lastError,
}: {
  setting: { ownEth: string | null; effectiveEth: string; ceilingEth: string } | undefined;
  /** Save (null returns to the default) with the account password. True when saved. */
  onSave: (amountEth: string | null, password: string) => Promise<boolean>;
  busy: boolean;
  lastError: string;
}) {
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  /** The checked amount waiting for the password; undefined while no sheet is open. */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const [refused, setRefused] = useState(false);
  const { t } = useLocale();
  const ceiling = setting?.ceilingEth ?? '0';
  const effective = setting?.effectiveEth ?? '0';

  async function confirm(password: string) {
    if (pending === undefined) return;
    setRefused(false);
    const ok = await onSave(pending, password);
    if (ok) {
      setPending(undefined);
      setValue('');
    } else {
      setRefused(true);
    }
  }

  return (
    <section className={PREF_CARD}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const raw = value.trim();
          if (raw !== '' && (!/^(\d+(\.\d*)?|\.\d+)$/.test(raw) || Number(raw) > Number(ceiling))) {
            setProblem(t('acct.qs.errRange', { max: ceiling }));
            return;
          }
          setProblem('');
          setRefused(false);
          setPending(raw === '' ? null : raw);
        }}
        className="grid gap-4 px-4 pb-5 pt-5"
      >
        <div className="grid gap-1">
          <FieldLabel>{t('acct.qs.field')}</FieldLabel>
          <p className="m-0 font-sans text-[13px] leading-[1.55] text-[#d9d4ca]">
            {!txPin.required
              ? t('acct.qs.testnet')
              : Number(effective) > 0
                ? withAmount(t('acct.qs.upTo'), `${effective} ETH`)
                : t('acct.qs.every')}
          </p>
        </div>
        <label className="flex min-h-[56px] w-full items-stretch overflow-hidden rounded-[12px] border border-[#2e2e33] bg-[#0d0d0e] transition-colors focus-within:border-sun/70">
          <input
            inputMode="decimal"
            placeholder={t('acct.qs.ph', { max: ceiling })}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setProblem('');
            }}
            aria-label={t('acct.qs.aria')}
            className="min-w-0 flex-1 bg-transparent px-4 font-sans text-[16px] text-white outline-none placeholder:text-[#6f6a62]"
          />
          <span className="flex shrink-0 items-center border-l border-[#26262a] px-4 font-sans text-[14px] text-[#b7b1a8]">ETH</span>
        </label>
        {problem ? (
          <p role="alert" className="m-0 font-sans text-[13px] text-[#f87171]">{problem}</p>
        ) : (
          <p className="m-0 flex items-center gap-2 font-sans text-[12.5px] text-[#9a958c]">
            <InfoGlyph /> {t('acct.qs.hint')}
          </p>
        )}
        <button
          type="submit"
          aria-haspopup="dialog"
          className="flex h-[54px] w-full items-center justify-center rounded-[12px] border border-[#5a4a1f] font-sans text-[16px] font-semibold text-sun hover:border-sun/70"
        >
          {t('acct.qs.save')}
        </button>
      </form>

      {pending !== undefined ? (
        <PasswordSheet
          tone="gold"
          icon={<BarsGlyph />}
          title={t('acct.qs.save')}
          text={
            pending === null
              ? t('acct.qs.default', { max: ceiling })
              : Number(pending) === 0
                ? t('acct.qs.willAsk')
                : withAmount(t('acct.qs.noAsk'), `${pending} ETH`)
          }
          confirmLabel={t('acct.save')}
          busyLabel={t('acct.saving')}
          busy={busy}
          error={refused ? lastError : ''}
          onCancel={() => setPending(undefined)}
          onConfirm={(pw) => void confirm(pw)}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------

export function SecurityPanel({
  email,
  emailVerified,
  onChangeEmail,
  onChangePassword,
  changingPassword,
  onSignOut,
  signingOut,
  wallet = null,
}: {
  email: string | null;
  emailVerified: boolean;
  onChangeEmail: () => void;
  /** Change the password. Resolves to the reason when refused, null when changed. */
  onChangePassword: (current: string, next: string) => Promise<string | null>;
  changingPassword: boolean;
  onSignOut: () => void;
  signingOut: boolean;
  /** Securing the wallet, shown after the settings when the account may use it. */
  wallet?: ReactNode;
}) {
  const [changing, setChanging] = useState(false);
  const { t } = useLocale();
  return (
    <section className={PREF_CARD}>
      <PrefHero
        eyebrow={t('acct.tab.security')}
        title={t('acct.sec.title')}
        accent={t('acct.sec.accent')}
        text={t('acct.sec.text')}
        art={<HeroArt src="/account/security-hero.webp" />}
      />

      <div className="grid grid-cols-1 gap-2.5 px-4 pb-5 pt-2">
        <Fold icon={<PersonGlyph />} title={t('acct.sec.signedInAs')} text={email || t('acct.sec.noEmail')}>
          {email ? (
            <span
              className={`inline-flex h-[24px] w-fit items-center gap-1.5 rounded-full border px-2.5 font-sans text-[12px] ${
                emailVerified ? 'border-[#1f4a2c] bg-[#0f2a18] text-[#4ade80]' : 'border-[#5a4a1f] bg-[#16130b] text-sun'
              }`}
            >
              <span className={`h-[7px] w-[7px] rounded-full ${emailVerified ? 'bg-[#4ade80]' : 'bg-sun'}`} aria-hidden />
              {t(emailVerified ? 'acct.sec.verified' : 'acct.sec.notVerified')}
            </span>
          ) : (
            <p className="m-0 font-sans text-[13px] text-[#9a958c]">{t('acct.sec.noEmailDot')}</p>
          )}
          <button
            type="button"
            onClick={onChangeEmail}
            className="inline-flex h-[44px] w-fit items-center rounded-[10px] border border-[#5a4a1f] px-3.5 font-sans text-[14px] font-medium text-sun hover:border-sun/70"
          >
            {t(email ? 'acct.sec.changeEmail' : 'acct.sec.addEmail')}
          </button>
        </Fold>

        <Fold icon={<LockGlyph />} title={t('acct.password')} text={t('acct.sec.passwordText')}>
          <button
            type="button"
            onClick={() => setChanging(true)}
            aria-haspopup="dialog"
            className="inline-flex h-[44px] w-fit items-center rounded-[10px] border border-[#5a4a1f] px-4 font-sans text-[14px] font-medium text-sun hover:border-sun/70"
          >
            {t('acct.sec.change')}
          </button>
        </Fold>

        <Fold
          icon={<ShieldGlyph />}
          title={t('acct.sec.twoStep')}
          text={t('acct.sec.twoStepText')}
          muted
          extra={<span className="shrink-0 rounded-full bg-[#1d1d20] px-3 py-1 font-sans text-[12px] text-[#9a958c]">{t('acct.sec.notYet')}</span>}
        >
          <p className="m-0 font-sans text-[13px] text-[#9a958c]">{t('acct.sec.notOffered')}</p>
        </Fold>

        <ActiveSessions />

        {wallet}

        {/*
          The signed-in app has no footer (AppChrome returns early for
          /dashboard), so without these the only copy of the agreement a user
          accepted is unreachable from inside the product.
        */}
        <Fold icon={<DocGlyph />} title={t('acct.sec.legal')} text={t('acct.sec.legalText')}>
          <div className="grid gap-2.5">
            <LegalCard href="/docs" icon={<DocGlyph />} title={t('acct.sec.docs')} text={t('acct.sec.docsText')} />
            <LegalCard href="/terms" icon={<ListGlyph />} title={t('acct.sec.terms')} text={t('acct.sec.termsText')} />
            <LegalCard href="/privacy" icon={<ShieldGlyph />} title={t('acct.sec.privacy')} text={t('acct.sec.privacyText')} />
          </div>
        </Fold>

        <Fold icon={<SignOutGlyph />} title={t(signingOut ? 'acct.sec.signingOut' : 'acct.sec.signOut')} text={t('acct.sec.signOutText')} danger>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="inline-flex h-[44px] w-full items-center justify-center rounded-[10px] border border-[#6b2430] font-sans text-[14px] font-medium text-[#f87171] hover:border-[#8a2f3c] disabled:opacity-60"
          >
            {t(signingOut ? 'acct.sec.signingOut' : 'acct.sec.signOut')}
          </button>
        </Fold>
      </div>

      {changing ? (
        <ChangePasswordSheet busy={changingPassword} onCancel={() => setChanging(false)} onChange={onChangePassword} onDone={() => setChanging(false)} />
      ) : null}
    </section>
  );
}

const RULES: Array<{ label: MessageKey; test: (p: string) => boolean }> = [
  { label: 'acct.pw.rule.length', test: (p) => p.length >= 8 },
  { label: 'acct.pw.rule.letter', test: (p) => /[a-zA-Z]/.test(p) },
  { label: 'acct.pw.rule.number', test: (p) => /[0-9]/.test(p) },
  { label: 'acct.pw.rule.special', test: (p) => /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(p) },
];

/**
 * New password twice, then the current one. The new one is checked against
 * the signup rules here and again on the server.
 */
function ChangePasswordSheet({
  busy,
  onCancel,
  onChange,
  onDone,
}: {
  busy: boolean;
  onCancel: () => void;
  onChange: (current: string, next: string) => Promise<string | null>;
  onDone: () => void;
}) {
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const { t } = useLocale();

  async function confirm(current: string) {
    const rule = validatePassword(next);
    if (!rule.ok) return setError(localPasswordError(rule.error, t));
    if (again !== next) return setError(t('acct.pw.errMatch'));
    if (current === next) return setError(t('acct.pw.errSame'));
    setError('');
    const refused = await onChange(current, next);
    if (refused) setError(refused);
    else onDone();
  }

  return (
    <PasswordSheet
      tone="gold"
      icon={<LockGlyph />}
      title={t('acct.pw.title')}
      text={t('acct.pw.text')}
      confirmLabel={t('acct.pw.title')}
      busyLabel={t('acct.pw.changing')}
      busy={busy}
      error={error}
      onCancel={onCancel}
      onConfirm={(current) => void confirm(current)}
      passwordLabel={t('acct.pw.current')}
      passwordPlaceholder={t('acct.pw.currentPh')}
      focusPassword={false}
    >
      <div className="grid gap-2">
        <FieldLabel>{t('acct.pw.new')}</FieldLabel>
        <SecretInput value={next} onChange={(v) => { setNext(v); setError(''); }} placeholder={t('acct.pw.newPh')} autoComplete="new-password" label={t('acct.pw.new')} autoFocus />
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-1 p-0 font-sans text-[12px]" aria-label={t('acct.pw.rules')}>
        {RULES.map((r) => {
          const met = r.test(next);
          return (
            <li key={r.label} className={`flex items-center gap-1.5 ${met ? 'text-[#4ade80]' : 'text-[#8f8a82]'}`}>
              <span className={`h-[6px] w-[6px] shrink-0 rounded-full ${met ? 'bg-[#4ade80]' : 'bg-[#4a4a50]'}`} aria-hidden />
              {t(r.label)}
            </li>
          );
        })}
      </ul>
      <div className="grid gap-2">
        <FieldLabel>{t('acct.pw.confirm')}</FieldLabel>
        <SecretInput value={again} onChange={(v) => { setAgain(v); setError(''); }} placeholder={t('acct.pw.confirmPh')} autoComplete="new-password" label={t('acct.pw.confirm')} />
      </div>
    </PasswordSheet>
  );
}

/** A closed security block. The header stays visible. The control is inside. */
function Fold({
  icon,
  title,
  text,
  extra,
  muted = false,
  danger = false,
  children,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  extra?: ReactNode;
  muted?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  const box = danger
    ? 'border-[#6b2430] bg-[linear-gradient(90deg,rgba(220,38,38,0.12),rgba(220,38,38,0.02))]'
    : 'border-[#26262a] bg-[#0f0f10]';
  const mark = danger ? 'bg-[#2a1216] text-[#f87171]' : muted ? 'bg-[#18181a] text-[#9a958c]' : 'bg-[#2a2210] text-sun';
  return (
    <details className={`group rounded-[16px] border ${box}`}>
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-4 p-4 text-left [&::-webkit-details-marker]:hidden">
        <span className={`flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[12px] ${mark}`} aria-hidden>
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-sans text-[15.5px] font-semibold text-white">{title}</span>
          <span className="mt-0.5 block truncate font-sans text-[13px] leading-[1.5] text-[#9a958c]">{text}</span>
        </span>
        {extra}
        <ChevronDownIcon size={16} className="shrink-0 text-[#9a958c] transition-transform group-open:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-[#26262a] px-4 pb-4 pt-3">{children}</div>
    </details>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type SessionRow = {
  id: string;
  label: string | null;
  kind: 'phone' | 'tablet' | 'computer' | null;
  model: string | null;
  place: string | null;
  networkPlace: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  current: boolean;
};

const KIND_NAME: Record<NonNullable<SessionRow['kind']>, MessageKey> = {
  phone: 'acct.sess.kind.phone',
  tablet: 'acct.sess.kind.tablet',
  computer: 'acct.sess.kind.computer',
};

/** "3 Nov 2026" in English; the reader's own date format otherwise. */
function signedInOn(iso: string, locale: keyof typeof DATE_LOCALE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (locale !== 'en') return d.toLocaleDateString(DATE_LOCALE[locale], { day: 'numeric', month: 'short', year: 'numeric' });
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** The server moves last_seen_at at most every 15 minutes, so inside that is "now". */
function activeAgo(iso: string | null, now: number, t: T): string {
  if (!iso) return '';
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return '';
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 16) return t('acct.sess.now');
  if (minutes < 60) return t('acct.sess.min', { n: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('acct.sess.hour', { n: String(hours) });
  const days = Math.floor(hours / 24);
  return days === 1 ? t('acct.sess.day') : t('acct.sess.days', { n: String(days) });
}

/** "Phone, Samsung SM-A155F", "Laptop or desktop", or the older label alone. */
function deviceTitle(row: SessionRow, t: T): string {
  const kind = row.kind ? t(KIND_NAME[row.kind]) : '';
  if (kind && row.model) return `${kind}, ${row.model}`;
  return kind || row.label || t(row.current ? 'acct.sess.thisBrowser' : 'acct.sess.another');
}

/**
 * Every live sign-in for this account. Each other device can be signed out on
 * its own, or all of them at once; this browser stays signed in either way.
 * A row names the kind of device, the model when the browser shared it, the
 * browser, the place, and when it was last used.
 */
function ActiveSessions() {
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  /** The row whose own Sign out is running. */
  const [ending, setEnding] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const { t, locale } = useLocale();
  // Read inside the load, so a language change does not fetch the sessions again.
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const res = await fetch('/api/account/sessions', { cache: 'no-store' });
        if (!gone) setNow(Date.now());
        const body = await res.json().catch(() => null);
        if (!res.ok || !body || !Array.isArray(body.sessions)) {
          if (!gone) setProblem(tRef.current('acct.sess.errLoad'));
          return;
        }
        if (!gone) setSessions(body.sessions);
      } catch {
        if (!gone) setProblem(tRef.current('acct.sess.errLoad'));
      }
    })();
    return () => {
      gone = true;
    };
  }, []);

  const others = sessions ? sessions.filter((row) => !row.current).length : 0;
  const onlyHere = sessions !== null && others === 0;

  async function signOutOne(id: string) {
    if (busy || ending) return;
    setEnding(id);
    setProblem('');
    setNote('');
    try {
      const res = await fetch('/api/account/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const body = await res.json().catch(() => null);
      // 404 means it was already gone, which is the outcome asked for.
      if (res.status !== 404 && (!res.ok || !body || body.ok !== true)) {
        setProblem(t('acct.sess.errOne'));
        return;
      }
      setSessions((rows) => (rows || []).filter((row) => row.id !== id));
      setNote(t('acct.sess.signedOutOne'));
    } catch {
      setProblem(t('acct.sess.errOne'));
    } finally {
      setEnding('');
    }
  }

  async function disconnect() {
    if (busy || ending || onlyHere) return;
    setBusy(true);
    setProblem('');
    setNote('');
    try {
      const res = await fetch('/api/account/sessions', { method: 'POST' });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.ok !== true) {
        setProblem(t('acct.sess.errOthers'));
        return;
      }
      setSessions((rows) => (rows || []).filter((row) => row.current));
      if (Number(body.removed) > 0) setNote(t('acct.sess.signedOutOthers'));
    } catch {
      setProblem(t('acct.sess.errOthers'));
    } finally {
      setBusy(false);
    }
  }

  const count =
    !sessions || sessions.length === 0
      ? ''
      : sessions.length === 1
        ? t('acct.sess.oneDevice')
        : t('acct.sess.devices', { n: String(sessions.length) });

  return (
    <details className="group rounded-[16px] border border-[#26262a] bg-[#0f0f10]">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-4 p-4 text-left [&::-webkit-details-marker]:hidden">
        <span className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[12px] bg-[#2a2210] text-sun" aria-hidden>
          <ScreenGlyph />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-sans text-[15.5px] font-semibold text-white">{t('acct.sess.title')}</span>
          <span className="mt-0.5 block font-sans text-[13px] leading-[1.5] text-[#9a958c]">{t('acct.sess.text')}</span>
        </span>
        {count ? <span className="shrink-0 font-sans text-[12px] text-[#9a958c]">{count}</span> : null}
        <ChevronDownIcon size={16} className="shrink-0 text-[#9a958c] transition-transform group-open:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-[#26262a] px-4 pb-4 pt-3">
        {problem ? <p className="m-0 font-sans text-[13px] text-[#f87171]">{problem}</p> : null}
        {sessions === null && !problem ? <p className="m-0 font-sans text-[13px] text-[#9a958c]">{t('acct.sess.loading')}</p> : null}
        {sessions && sessions.length > 0 ? (
          <ul className="m-0 grid list-none gap-2 p-0">
            {sessions.map((row) => {
              const when = signedInOn(row.createdAt, locale);
              const active = row.current ? t('acct.sess.now') : activeAgo(row.lastSeenAt, now, t);
              const title = deviceTitle(row, t);
              const times = [when ? t('acct.sess.signedIn', { date: when }) : '', active].filter(Boolean).join(' · ');
              return (
                <li key={row.id} className="rounded-[12px] border border-[#26262a] bg-[#141416] px-3 py-2.5">
                  <span className="flex items-center justify-between gap-3">
                    <span className="min-w-0 break-words font-sans text-[14px] font-medium text-white">{title}</span>
                    {row.current ? (
                      <span className="shrink-0 rounded-full border border-[#5a4a1f] px-2 py-0.5 font-sans text-[11px] text-sun">
                        {t('acct.sess.thisDevice')}
                      </span>
                    ) : null}
                  </span>
                  {row.label && row.label !== title ? (
                    <span className="mt-0.5 block font-sans text-[13px] text-[#d9d4ca]">{row.label}</span>
                  ) : null}
                  {row.place ? <span className="mt-0.5 block font-sans text-[13px] text-[#d9d4ca]">{row.place}</span> : null}
                  {row.networkPlace ? (
                    <span className="mt-0.5 block font-sans text-[12px] text-[#9a958c]">{t('acct.sess.network', { place: row.networkPlace })}</span>
                  ) : null}
                  {times ? <span className="mt-0.5 block font-sans text-[12px] text-[#9a958c]">{times}</span> : null}
                  {row.current ? null : (
                    <button
                      type="button"
                      onClick={() => void signOutOne(row.id)}
                      disabled={busy || Boolean(ending)}
                      aria-label={t('acct.sess.signOutAria', { device: title })}
                      className="mt-2 inline-flex h-[44px] items-center justify-center rounded-[10px] border border-[#2e2e33] px-4 font-sans text-[13px] font-medium text-[#d9d4ca] hover:border-[#5a4a1f] hover:text-sun disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t(ending === row.id ? 'acct.sec.signingOut' : 'acct.sec.signOut')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {onlyHere ? <p className="m-0 font-sans text-[13px] text-[#9a958c]">{t('acct.sess.onlyHere')}</p> : null}
        {note ? <p className="m-0 font-sans text-[13px] text-[#d9d4ca]">{note}</p> : null}
        <button
          type="button"
          onClick={() => void disconnect()}
          disabled={busy || Boolean(ending) || sessions === null || onlyHere}
          className="inline-flex h-[44px] w-full items-center justify-center rounded-[10px] border border-[#5a4a1f] px-4 font-sans text-[14px] font-medium text-sun hover:border-sun/70 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t(busy ? 'acct.sec.signingOut' : 'acct.sess.disconnect')}
        </button>
      </div>
    </details>
  );
}

function LegalCard({ href, icon, title, text }: { href: string; icon: ReactNode; title: string; text: string }) {
  return (
    <a
      href={href}
      className="flex min-h-[64px] items-center gap-3 rounded-[16px] border border-[#26262a] bg-[#0f0f10] p-4 no-underline transition-colors hover:border-[#3a3a3e] sm:block"
    >
      <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-[#1d1d20] text-[#d9d4ca]" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1 sm:mt-3 sm:block">
        <span className="flex items-center justify-between gap-2 font-sans text-[15px] font-semibold text-white">
          {title}
          <span className="text-[#9a958c]" aria-hidden>
            <ChevronGlyph />
          </span>
        </span>
        <span className="mt-0.5 block font-sans text-[13px] leading-[1.5] text-[#9a958c]">{text}</span>
      </span>
    </a>
  );
}

// ---------------------------------------------------------------------------
// Glyphs
// ---------------------------------------------------------------------------

function svg(children: ReactNode, size = 20) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const KeypadGlyph = () =>
  svg(
    <>
      {[6, 12, 18].flatMap((y) => [6, 12, 18].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" fill="currentColor" stroke="none" />))}
    </>
  );
const ArrowGlyph = () => svg(<path d="M5 12h14M13 6l6 6-6 6" />, 22);
const BarsGlyph = () => svg(<path d="M6 19v-6M10 19V9M14 19v-9M18 19V5" />);
const WalletGlyph = () => svg(<><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" /><path d="M8 6V4.5h8V6M15.5 13h1.5" /></>, 22);
const EthGlyph = () => svg(<><path d="M12 3l6 9-6 3.5L6 12z" /><path d="M6 13.5l6 7.5 6-7.5-6 3.5z" /></>, 22);
const InfoGlyph = () => svg(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>, 16);
const ScreenGlyph = () => svg(<><rect x="3.5" y="4.5" width="17" height="11.5" rx="2" /><path d="M9 20h6M12 16v4" /></>);
const DocGlyph = () => svg(<><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z" /><path d="M14 3.5V8h4M9.5 12.5h5M9.5 16h5" /></>);
const ListGlyph = () => svg(<><rect x="5" y="3.5" width="14" height="17" rx="2" /><path d="M9 8.5h6M9 12h6M9 15.5h4" /></>);
const SignOutGlyph = () => svg(<><path d="M14 4.5H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1H14" /><path d="M10.5 12H20M16.5 8l3.5 4-3.5 4" /></>, 22);

function EyeGlyph({ off }: { off: boolean }) {
  return svg(
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
      {off ? <path d="M4 4l16 16" /> : null}
    </>
  );
}

'use client';

import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';

const COUNTRY_CODES = [
  { code: '+44', label: 'United Kingdom' },
  { code: '+1', label: 'United States / Canada' },
  { code: '+234', label: 'Nigeria' },
  { code: '+91', label: 'India' },
  { code: '+27', label: 'South Africa' },
  { code: '+254', label: 'Kenya' },
  { code: '+233', label: 'Ghana' },
  { code: '+49', label: 'Germany' },
  { code: '+33', label: 'France' },
  { code: '+971', label: 'UAE' },
  { code: '+65', label: 'Singapore' },
  { code: '+81', label: 'Japan' },
  { code: '+61', label: 'Australia' },
  { code: '+55', label: 'Brazil' },
] as const;

/** A numbered or lettered badge, in the homepage's step style. */
function Badge({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return (
    <span
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border font-sans text-sm font-semibold ${
        warn ? 'border-gold/50 bg-[#1f160b] text-gold' : 'border-lime/35 bg-[#1c160b] text-lime'
      }`}
      aria-hidden
    >
      {children}
    </span>
  );
}

const PANEL = 'rounded-xl border border-border bg-surface/70 p-5 sm:p-6';
const EYEBROW = 'text-xs font-semibold uppercase tracking-[0.22em] text-lime';

/**
 * Multi-user guide. One shared bot per channel; each user is a different chat.
 * The same account can be linked on WhatsApp and Telegram at the same time.
 */
export function HowToCallBot({ compact = false }: { compact?: boolean }) {
  const [dial, setDial] = useState('+44');
  const sampleDisplay = useMemo(() => `${dial}  ••• ••• ••••`, [dial]);

  return (
    <section className={compact ? 'space-y-5' : 'space-y-6'}>
      <div className="max-w-2xl">
        <p className={EYEBROW}>How to call the bot</p>
        <h2 className="mt-3 font-sans text-2xl font-bold tracking-wide text-paper sm:text-3xl">
          One bot. Many users.
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
          Flizy runs <span className="text-paper">one bot on WhatsApp and one on Telegram</span>.
          Everyone (you and your friends) messages that same bot. Each person is recognized by{' '}
          <span className="text-paper">their own chat id</span>, not by sharing your phone.
        </p>
      </div>

      <div className={PANEL}>
        <p className="font-sans text-base font-semibold tracking-wide text-paper">If a friend signs up</p>
        <ol className="mt-4 grid gap-3 sm:grid-cols-2">
          {[
            <>They create an account on this website (their email).</>,
            <>
              On <span className="text-paper">their phone</span>, they open Dashboard → Connect a chat app → Generate code →{' '}
              <span className="text-paper">Open WhatsApp</span> or <span className="text-paper">Open Telegram</span>.
            </>,
            <>They send the link message from their own chat app to the bot.</>,
            <>
              The bot replies <span className="text-paper">in their chat</span> (not in yours).
            </>,
          ].map((step, i) => (
            <li key={i} className="flex items-start gap-3 rounded-lg border border-border bg-ink/50 p-4 text-sm leading-relaxed text-muted">
              <Badge>{String(i + 1).padStart(2, '0')}</Badge>
              <span className="pt-1.5">{step}</span>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-xs leading-relaxed text-muted">
          One code works on either app, and one account can hold both. Message yourself is only for
          the person who runs the WhatsApp bot on that phone. Friends link from the dashboard on
          their own device.
        </p>
      </div>

      <div className={PANEL}>
        <p className="font-sans text-base font-semibold tracking-wide text-paper">Same account, two chat apps</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {[
            { app: 'WhatsApp', cmd: 'send 0.001 to john', note: 'Then reply confirm. A leading flizy still works.' },
            { app: 'Telegram', cmd: '/send 0.001 to john', note: 'Then tap Confirm. Share your number with /phone so claims sent to it reach you.' },
          ].map((c) => (
            <div key={c.app} className="rounded-xl border border-border bg-[linear-gradient(165deg,#191510,#100e0b)] p-4">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-lime">{c.app}</p>
              <p className="ml-auto mt-3 w-fit max-w-full rounded-xl rounded-br-sm border border-lime/35 bg-[#2a2210] px-3 py-2 font-mono text-xs text-paper sm:text-sm">
                {c.cmd}
              </p>
              <p className="mt-3 text-xs leading-relaxed text-muted sm:text-sm">{c.note}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-muted">
          Same wallet, same trusted list, same limits, same history on both. A number belongs to
          exactly one Flizy account.
        </p>
        <div className="mt-5 rounded-lg border border-border bg-ink/50 p-4">
          <p className="font-sans text-sm font-semibold text-paper">Send to a phone number</p>
          <p className="mt-2 w-fit rounded-lg border border-lime/30 bg-[#2a2210] px-3 py-1.5 font-mono text-xs text-paper sm:text-sm">
            send 0.01 ETH to +234 708 043 7343
          </p>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Phone numbers must include the country code. You can pick one country when you sign up,
            and change it later on Account. Chat then adds that code. It is optional.
          </p>
        </div>
      </div>

      <div className={`${PANEL} grid gap-4 sm:grid-cols-[minmax(0,17rem)_1fr]`}>
        <div>
          <label className="label" htmlFor="dial-code">
            Country code
          </label>
          <select id="dial-code" className="input" value={dial} onChange={(e) => setDial(e.target.value)}>
            {COUNTRY_CODES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code} · {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Number format (example only)</label>
          <div className="mono-box flex min-h-[44px] items-center text-base text-lime sm:text-lg">{sampleDisplay}</div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
            Example format for any country. The live bot number is not shown on the public site.
            Users open the bot from the dashboard after signup.
          </p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <div className={`${PANEL} flex gap-3`}>
          <Badge>A</Badge>
          <div className="min-w-0">
            <p className="font-sans text-sm font-semibold text-paper">Any user (recommended)</p>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Sign up → Dashboard → Connect a chat app → Open WhatsApp or Telegram → send the code.
              Chat stays between that user and the bot.
            </p>
          </div>
        </div>
        <div className={`${PANEL} flex gap-3`}>
          <Badge>B</Badge>
          <div className="min-w-0">
            <p className="font-sans text-sm font-semibold text-paper">Bot operator only</p>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              If this phone hosts the bot, you can test in Message yourself. Friends should not use
              that — they use A on their own phones.
            </p>
          </div>
        </div>
        <div className={`${PANEL} flex gap-3`}>
          <Badge warn>!</Badge>
          <div className="min-w-0">
            <p className="font-sans text-sm font-semibold text-paper">Do not</p>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Type Flizy commands inside random contacts or groups. Only the bot chat counts.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <Link href="/signup" className="btn btn-primary min-h-[48px] w-full justify-center px-6 sm:w-auto">
          Create account
        </Link>
        <Link href="/dashboard" className="btn btn-ghost min-h-[48px] w-full justify-center px-5 sm:w-auto">
          Open dashboard
        </Link>
      </div>

      <div className="home-cta relative overflow-hidden rounded-2xl border border-lime/30 p-6 sm:p-8">
        <p className={EYEBROW}>Get test money</p>
        <h3 className="mt-3 font-sans text-xl font-bold tracking-wide text-paper sm:text-2xl">Fund your Flizy wallet</h3>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Claim 100 test dollars (tUSD) once a day and 0.02 test ETH for fees once every 72 hours,
          each in one tap, straight into your Flizy wallet. No address to copy and no other site.
        </p>
        <ol className="mt-5 grid gap-3 sm:grid-cols-3">
          {['Verify your email and choose a username', 'Open Wallet, then Fund', 'Tap Claim'].map((step, i) => (
            <li key={step} className="flex items-center gap-3 rounded-lg border border-border bg-ink/60 p-3 text-xs leading-relaxed text-muted sm:text-sm">
              <Badge>{`${i + 1}.`}</Badge>
              {step}
            </li>
          ))}
        </ol>
        <div className="mt-5">
          <Link href="/dashboard/wallet?s=fund" className="btn btn-primary min-h-[48px] w-full justify-center px-6 sm:w-auto">
            Claim test ETH
          </Link>
        </div>
      </div>

      {!compact ? (
        <div className={PANEL}>
          <p className="text-xs leading-relaxed text-muted">
            Quick commands. WhatsApp takes these words. A leading flizy still works. Telegram uses a slash.
          </p>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              ['help', '/help'],
              ['me', '/me'],
              ['balance', '/balance'],
              ['add wallet 0x…', '/add wallet 0x…'],
              ['send 0.0001 to john', '/send 0.0001 to john'],
              ['confirm', 'confirm or the button'],
            ].map(([wa, tg]) => (
              <div key={wa} className="flex flex-wrap items-baseline gap-x-2 rounded-lg border border-border bg-ink/60 px-3 py-2.5 font-mono text-xs sm:text-sm">
                <span className="text-lime">{wa}</span>
                <span className="text-muted">· {tg}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

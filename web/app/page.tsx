import Link from 'next/link';
import type { ReactNode } from 'react';
import { DiscordGlyph, TelegramGlyph, WhatsAppGlyph } from '../components/ExploreIcons';
import { HeroVideo } from '../components/HeroVideo';
import { ResumeChatLink } from '../components/ResumeChatLink';
import { footerBotLinks } from '../lib/botPublic';
import { hasSessionCookie } from '../lib/cookies';

/**
 * Opening page: what flizy.app shows before sign up or sign in. The hero has
 * the wallet drawn in code (an illustration, not live data) over a slow gold
 * arc; the launch video has its own section, which "See how it works" scrolls
 * to. The chat cards quote the bots' real replies (lib/engine/plan.js,
 * lib/commands/render.js), shortened.
 *
 * The three chat apps keep their own brand colours on their logos and on the
 * chat bubbles: an exception to the site's no-blue palette for these
 * third-party marks only. Everything else stays gold.
 */

/** Each chat app with its logo (components/ExploreIcons.tsx) and brand colours. */
const APPS: Array<{ name: string; icon: ReactNode; brand: string; bubble: string }> = [
  { name: 'WhatsApp', icon: <WhatsAppGlyph />, brand: '#25D366', bubble: '#005C4B' },
  { name: 'Telegram', icon: <TelegramGlyph />, brand: '#2AABEE', bubble: '#2B7FD4' },
  { name: 'Discord', icon: <DiscordGlyph />, brand: '#5865F2', bubble: '#5865F2' },
];
const app = (name: string) => APPS.find((a) => a.name === name) ?? APPS[0];

const FEATURES: Array<{ t: string; d: string; icon: ReactNode }> = [
  { t: 'Pay and get paid', d: 'Send and receive crypto with a username, phone number or email.', icon: <WalletIcon /> },
  { t: 'Ask, split and collect', d: 'Request money, split bills or collect into a shared pot from chat.', icon: <StackIcon /> },
  { t: 'Swap', d: 'Exchange tokens with a clear quote before you confirm.', icon: <SwapIcon /> },
  { t: 'One account', d: 'Use the same wallet on WhatsApp, Telegram and the Flizy app.', icon: <StackIcon /> },
];

const STEPS = [
  { n: '01', t: 'Create an account', d: 'Sign up and verify your email.', href: '/signup' },
  { n: '02', t: 'Choose a username', d: 'Your @username is how people pay you.', href: '/dashboard/account' },
  { n: '03', t: 'Fund your wallet', d: 'Claim test funds (tUSD) and GIWA ETH to try it out.', href: '/dashboard/wallet?s=fund' },
];

export default async function HomePage() {
  const signedIn = await hasSessionCookie();
  const openHref = signedIn ? '/dashboard' : '/signup';
  // Each chip opens that app's Flizy bot (lib/botPublic.ts); the guide when one is not configured.
  const { telegramUrl, whatsappUrl } = footerBotLinks();
  const botHref: Record<string, string> = {
    WhatsApp: whatsappUrl ?? '/how-it-works',
    Telegram: telegramUrl ?? '/how-it-works',
    Discord: '/api/discord/add?to=account',
  };
  return (
    <div className="fade-up space-y-20 md:space-y-28">
      {signedIn ? <ResumeChatLink /> : null}

      {/* Hero */}
      <section className="relative grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-10">
        <div className="relative z-10 max-w-xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-lime/30 bg-surface/80 px-3 py-1.5 text-xs text-paper">
            <StackIcon className="h-3.5 w-3.5 text-lime" />
            On GIWA
          </span>
          <h1 className="mt-6 font-sans text-[2.6rem] font-bold leading-[1.05] tracking-wide text-paper sm:text-6xl">
            The social crypto wallet for <span className="text-[#f5c842]">everyone.</span>
          </h1>
          <p className="mt-6 max-w-md text-base leading-relaxed text-paper/80 md:text-lg">
            Send, receive and manage crypto through WhatsApp, Telegram and the Flizy app. Simple, fast and built for real people.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href={openHref} className="btn btn-primary min-h-[48px] gap-2 px-6">
              Open App
              <ArrowIcon />
            </Link>
            <a href="#see-it" className="btn btn-ghost min-h-[48px] gap-2 px-5">
              <PlayIcon />
              See how it works
            </a>
          </div>
          <p className="mt-5 text-xs leading-relaxed text-muted">
            {signedIn ? (
              'You are signed in. Continue in the app.'
            ) : (
              <>
                GIWA Sepolia testnet: test funds have no real value.{' '}
                <Link href="/login" className="text-muted underline-offset-4 hover:text-lime">
                  Already have an account?
                </Link>
              </>
            )}
          </p>
        </div>
        <HeroPhone />
      </section>

      {/* What it does */}
      <section id="features" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((item, i) => (
          <div
            key={item.t}
            className={`rounded-xl border p-6 ${i === 0 ? 'border-lime/45 bg-[linear-gradient(165deg,#221b0e,#141109)]' : 'border-border bg-surface/70'}`}
          >
            <span className="text-lime">{item.icon}</span>
            <h2 className="mt-5 font-sans text-lg font-semibold tracking-wide text-paper">{item.t}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{item.d}</p>
          </div>
        ))}
      </section>

      {/* The video */}
      <section id="see-it" className="scroll-mt-24 space-y-6">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-lime">See it in action</p>
          <h2 className="mt-3 font-sans text-3xl font-bold tracking-wide text-paper md:text-4xl">From a chat message to a payment.</h2>
        </div>
        <HeroVideo />
      </section>

      {/* Where it works */}
      <section className="grid items-center gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-lime">Works where you chat</p>
          <h2 className="mt-3 font-sans text-3xl font-bold leading-tight tracking-wide text-paper md:text-4xl">
            Your wallet, inside your favourite apps.
          </h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-paper/75 md:text-base">
            Use Flizy on WhatsApp, Telegram or the web. Same account, same balance, everywhere.
          </p>
          <ul className="mt-6 flex flex-wrap gap-3" aria-label="Where Flizy works">
            {APPS.map((a) => (
              <li key={a.name}>
                <a
                  href={botHref[a.name]}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open Flizy on ${a.name}`}
                  className="inline-flex min-h-[44px] items-center gap-2.5 rounded-lg border border-border bg-surface px-3 pr-4 text-sm text-paper no-underline transition-colors hover:border-lime/50"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg text-white" style={{ background: a.brand }}>
                    {a.icon}
                  </span>
                  {a.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative pb-4 pt-8 sm:min-h-[460px]">
          {/* A glass panel behind the two windows. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-6 bottom-0 top-4 hidden rounded-[28px] border border-lime/20 bg-[linear-gradient(160deg,rgba(224,184,74,0.08),rgba(255,255,255,0.02))] shadow-[0_0_60px_rgba(224,184,74,0.08)] backdrop-blur-sm sm:block"
          />
          <div className="relative grid gap-10 sm:absolute sm:inset-0 sm:block">
            <div className="relative z-10 sm:absolute sm:bottom-2 sm:left-0 sm:w-[53%] sm:-rotate-[3deg]">
              <ChatWindow
                app="WhatsApp"
                name="Flizy"
                sub="Bot"
                badge="left"
                you="send 0.01 ETH to @ada"
                ticks
                title="Transfer plan"
                lines={['Amount:  0.01 ETH', 'To:      @ada']}
                reply="Reply CONFIRM to send, or CANCEL to stop."
              />
            </div>
            <div className="relative sm:absolute sm:right-0 sm:top-6 sm:w-[51%] sm:rotate-[3deg]">
              <ChatWindow
                app="Telegram"
                name="Flizy Bot"
                sub="bot"
                badge="right"
                you="flizy buy 0.005 flz"
                title="Swap plan"
                lines={['You asked for: 0.005 FLZ']}
                reply="Reply CONFIRM to swap, or CANCEL to stop."
              />
            </div>
          </div>
        </div>
      </section>

      {/* Getting started */}
      <section className="space-y-8">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-lime">Get started in minutes</p>
          <h2 className="mt-3 font-sans text-3xl font-bold tracking-wide text-paper md:text-4xl">From account to first payment.</h2>
        </div>
        <ol className="grid gap-4 md:grid-cols-3">
          {STEPS.map((step) => (
            <li key={step.n}>
              <Link
                href={step.href}
                className="flex h-full items-start gap-4 rounded-xl border border-border bg-surface/70 p-5 no-underline transition-colors hover:border-lime/40"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-lime/35 bg-[#1c160b] font-sans text-base font-semibold text-lime">
                  {step.n}
                </span>
                <span>
                  <span className="block font-sans text-base font-semibold tracking-wide text-paper">{step.t}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-muted">{step.d}</span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      {/* Closing */}
      <section className="home-cta relative overflow-hidden rounded-2xl border border-lime/30 p-8 md:p-12">
        <div className="relative z-10 flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="font-sans text-3xl font-bold tracking-wide text-paper md:text-4xl">Ready when you are.</h2>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-paper/75 md:text-base">
              Create an account, link your messaging app and try a small test send today.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href={openHref} className="btn btn-primary min-h-[48px] gap-2 px-6">
              {signedIn ? 'Open App' : 'Create account'}
              <ArrowIcon />
            </Link>
            <Link href="/how-it-works" className="btn btn-ghost min-h-[48px] gap-2 px-5">
              <BookIcon />
              Open guide
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

/** The wallet on a phone, drawn in code: an illustration with test amounts, not anyone's data. */
function HeroPhone() {
  return (
    <div className="relative mx-auto flex w-full max-w-[420px] justify-center overflow-hidden py-10 lg:max-w-none">
      <div className="home-arc pointer-events-none absolute inset-x-0 top-1/2 mx-auto h-[460px] w-[460px] -translate-y-1/2 rounded-full" aria-hidden />
      <figure className="relative z-10 m-0 w-[270px] rotate-[4deg] rounded-[2.6rem] border border-[#3a3226] bg-[#0d0c0a] p-3 shadow-[0_40px_90px_rgba(0,0,0,0.6)] sm:w-[300px]">
        <figcaption className="sr-only">An illustration of the Flizy wallet: a test balance with Send, Receive, Swap and More.</figcaption>
        <div className="overflow-hidden rounded-[2.1rem] bg-[linear-gradient(180deg,#14120f,#0b0a09)] px-4 pb-6 pt-3" aria-hidden>
          <div className="flex items-center justify-between px-2 text-[10px] font-semibold text-paper">
            <span>9:41</span>
            <span className="h-4 w-20 rounded-full bg-black" />
            <span className="tracking-widest">...</span>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <span className="flex items-center gap-2 font-sans text-sm font-semibold text-paper">
              <Logo small />
              Flizy
            </span>
            <span className="h-7 w-7 rounded-md border border-lime/40" />
          </div>
          <div className="mt-4 rounded-2xl border border-border bg-surface px-4 py-5 text-center">
            <p className="text-[11px] text-muted">Total Balance</p>
            <p className="mt-1 font-sans text-3xl font-bold text-paper">$100.00</p>
            <p className="text-[11px] text-muted">(tUSD)</p>
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2">
            {['Send', 'Receive', 'Swap', 'More'].map((a) => (
              <div key={a} className="flex flex-col items-center gap-1 rounded-xl border border-border bg-surface py-2.5">
                <span className="h-3.5 w-3.5 rounded-sm border-2 border-lime" />
                <span className="text-[9px] text-paper">{a}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 divide-y divide-border rounded-2xl border border-border bg-surface">
            {[
              ['tUSD', 'Test Dollar', '100.00'],
              ['GIWA ETH', 'Test ETH', '0.02'],
            ].map(([sym, name, amt]) => (
              <div key={sym} className="flex items-center justify-between px-3 py-2.5">
                <span className="flex items-center gap-2">
                  <span className="h-6 w-6 rounded-full bg-[radial-gradient(circle_at_35%_30%,#f5d77a,#b8862f)]" />
                  <span>
                    <span className="block text-[11px] font-semibold text-paper">{sym}</span>
                    <span className="block text-[9px] text-muted">{name}</span>
                  </span>
                </span>
                <span className="text-[11px] font-semibold text-paper">{amt}</span>
              </div>
            ))}
          </div>
        </div>
      </figure>
    </div>
  );
}

/** A chat window quoting what the bot replies (shortened), in the app's colours. */
function ChatWindow({
  app: appName,
  name,
  sub,
  badge,
  you,
  ticks = false,
  title,
  lines,
  reply,
}: {
  app: string;
  name: string;
  sub: string;
  badge: 'left' | 'right';
  you: string;
  ticks?: boolean;
  title: string;
  lines: string[];
  reply: string;
}) {
  const a = app(appName);
  return (
    <figure className="relative m-0 rounded-2xl border border-white/10 bg-[linear-gradient(170deg,#1b1a18,#111110)] shadow-[0_30px_70px_rgba(0,0,0,0.55)]">
      <span
        aria-hidden
        className={`absolute -top-5 flex h-12 w-12 items-center justify-center rounded-2xl text-white shadow-[0_12px_28px_rgba(0,0,0,0.5)] ${badge === 'left' ? '-left-3' : '-right-3'}`}
        style={{ background: a.brand }}
      >
        {a.icon}
      </span>
      <figcaption className={`flex items-center gap-3 border-b border-white/10 py-3 pr-4 ${badge === 'left' ? 'pl-11' : 'pl-4'}`}>
        <span aria-hidden className="text-paper/70">
          &larr;
        </span>
        <Logo small />
        <span>
          <span className="block font-sans text-sm font-semibold text-paper">{name}</span>
          <span className="block text-[11px] text-muted">{sub}</span>
        </span>
        <span className="sr-only">On {appName}</span>
      </figcaption>
      <div className="space-y-3 p-4 font-sans text-[13px] leading-relaxed">
        <div className="ml-auto w-fit max-w-[92%] rounded-xl rounded-br-sm px-3 py-2 text-white" style={{ background: a.bubble }}>
          <p className="m-0 font-mono text-[12px]">{you}</p>
          <p className="m-0 mt-0.5 text-right text-[10px] text-white/70">
            10:24{ticks ? <span aria-hidden className="ml-1 text-[#53BDEB]">&#10003;&#10003;</span> : null}
          </p>
        </div>
        <div className="w-fit max-w-[95%] rounded-xl rounded-bl-sm bg-[#262523] px-3 py-2 text-paper">
          <p className="m-0 font-semibold">{title}</p>
          {lines.map((l) => (
            <p key={l} className="m-0 whitespace-pre font-mono text-[12px] text-paper/85">
              {l}
            </p>
          ))}
          <p className="m-0 mt-2 text-paper/85">{reply}</p>
          <p className="m-0 mt-0.5 text-right text-[10px] text-muted">10:24</p>
        </div>
      </div>
    </figure>
  );
}

function Logo({ small = false }: { small?: boolean }) {
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md border border-lime/50 bg-surface font-sans font-bold text-lime ${small ? 'h-7 w-7 text-xs' : 'h-9 w-9 text-base'}`}
      aria-hidden
    >
      F.
    </span>
  );
}

const svg = 'fill-none stroke-current';

function WalletIcon() {
  return (
    <svg viewBox="0 0 24 24" className={`h-7 w-7 ${svg}`} strokeWidth="1.6" aria-hidden>
      <rect x="3" y="6" width="18" height="13" rx="2.5" />
      <path d="M3 9.5h18M16 14h2" />
    </svg>
  );
}

function StackIcon({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} ${svg}`} strokeWidth="1.6" aria-hidden>
      <path d="m12 3 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg viewBox="0 0 24 24" className={`h-7 w-7 ${svg}`} strokeWidth="1.6" aria-hidden>
      <path d="M4 8h14l-3-3M20 16H6l3 3" />
    </svg>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" className={`h-4 w-4 ${svg}`} strokeWidth="2" aria-hidden>
      <path d="M5 12h14m-5-5 5 5-5 5" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" className={`h-5 w-5 ${svg}`} strokeWidth="1.6" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="m10 8.5 5 3.5-5 3.5v-7Z" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg viewBox="0 0 24 24" className={`h-5 w-5 ${svg}`} strokeWidth="1.6" aria-hidden>
      <path d="M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5m0-13c2-1.5 5-2 8-1.5v13c-3-.5-6 0-8 1.5m0-13v13" />
    </svg>
  );
}

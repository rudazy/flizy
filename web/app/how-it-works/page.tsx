import type { Metadata } from 'next';
import Link from 'next/link';
import { HowToCallBot } from '../../components/HowToCallBot';
import {
  StructuredData,
  breadcrumbJsonLd,
  faqJsonLd,
} from '../../components/StructuredData';
import { FLIZY_FAQ, faqAnchor } from '../../lib/flizyFaq';
import { pageMetadata } from '../../lib/seo';
import { localTitle } from '../../lib/i18n/server';
import { siteOrigin } from '../../lib/siteOrigin';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'How Flizy works: send crypto on WhatsApp & Telegram',
    tabTitle: await localTitle('title.howItWorks'),
    description:
      'Set up Flizy once on the web, then send crypto from WhatsApp or Telegram. Account, funding, link code, and everyday chat sends.',
    path: '/how-it-works',
  });
}

export default function HowItWorksPage() {
  const origin = siteOrigin();

  return (
    <div className="fade-up mx-auto max-w-4xl space-y-12 md:space-y-16">
      <StructuredData
        data={breadcrumbJsonLd(origin, [
          { name: 'Home', path: '/' },
          { name: 'How it works', path: '/how-it-works' },
        ])}
      />
      <StructuredData data={faqJsonLd(FLIZY_FAQ)} />

      <nav className="text-xs text-muted" aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href="/" className="text-muted no-underline hover:text-lime">
              Home
            </Link>
          </li>
          <li aria-hidden className="text-border">
            /
          </li>
          <li className="text-paper">How it works</li>
        </ol>
      </nav>

      <div className="relative overflow-hidden rounded-2xl border border-border bg-[linear-gradient(165deg,#17130c,#0d0c0a)] p-6 sm:p-10">
        <div className="home-arc pointer-events-none absolute -right-40 top-1/2 h-[420px] w-[420px] -translate-y-1/2 rounded-full opacity-70" aria-hidden />
        <p className="relative text-xs font-semibold uppercase tracking-[0.22em] text-lime">Guide</p>
        <h1 className="relative mt-4 font-sans text-4xl font-bold tracking-wide text-paper sm:text-5xl">
          How to use Flizy
        </h1>
        <p className="relative mt-4 max-w-xl text-sm leading-relaxed text-paper/75 sm:text-base">
          One clean guide for every country. Setup on the website. Everyday sends on WhatsApp or
          Telegram, whichever you already use.
        </p>
      </div>

      <HowToCallBot />

      <section id="discord" className="scroll-mt-24 space-y-5 rounded-2xl border border-border bg-surface/70 p-6 sm:p-8" aria-labelledby="discord-heading">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-lime">Discord</p>
          <h2 id="discord-heading" className="mt-3 font-sans text-2xl font-bold tracking-wide text-paper sm:text-3xl">
            Flizy on Discord
          </h2>
        </div>
        <p className="max-w-xl text-sm leading-relaxed text-muted sm:text-base">
          Add Flizy to a server, or to your own Discord account to use it in any server and in your
          DMs. You use it with slash commands such as /send and /balance, and only you see your
          commands and the replies: nobody else in the channel does.
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <a href="/api/discord/add?to=server" target="_blank" rel="noreferrer" className="btn btn-primary min-h-[48px] w-full justify-center px-6 sm:w-auto">
            Add to a server
          </a>
          <a href="/api/discord/add?to=account" target="_blank" rel="noreferrer" className="btn btn-ghost min-h-[48px] w-full justify-center px-5 sm:w-auto">
            Add to my Discord
          </a>
        </div>
        <p className="max-w-xl text-xs leading-relaxed text-muted sm:text-sm">
          Then link your Flizy account: in Discord, use /link with a code from Account, Chat apps, or
          sign in with Discord under Account, Platforms and you are linked already.
        </p>
        <div className="rounded-xl border border-border bg-ink/50 p-5">
          <h3 className="font-sans text-base font-semibold tracking-wide text-paper">Keep Flizy in one channel</h3>
          <p className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">
            For server admins who want Flizy&apos;s commands in a single channel, apart from other
            bots:
          </p>
          <ol className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              'Open Server Settings, then Integrations, then Flizy.',
              'Under Channels, turn off All Channels and add the one you want, such as #flizy.',
              'To go further, limit it to certain roles there too.',
            ].map((step, i) => (
              <li key={step} className="flex items-start gap-3 rounded-lg border border-border bg-surface/70 p-3 text-xs leading-relaxed text-muted sm:text-sm">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-lime/35 bg-[#1c160b] font-sans text-xs font-semibold text-lime" aria-hidden>
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span className="pt-1">{step}</span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">
            This keeps the command list tidy. Replies are private wherever Flizy is used. People who
            added Flizy to their own account can still use it anywhere.
          </p>
        </div>
      </section>

      <section className="space-y-4" aria-labelledby="faq-heading">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-lime">FAQ</p>
          <h2 id="faq-heading" className="mt-3 font-sans text-2xl font-bold tracking-wide text-paper sm:text-3xl">
            Common questions
          </h2>
        </div>
        <dl className="grid gap-3 md:grid-cols-2">
          {FLIZY_FAQ.map((item, index) => (
            <div
              key={item.question}
              id={faqAnchor(index)}
              className="scroll-mt-24 rounded-xl border border-border bg-surface/70 p-5 transition-colors target:border-lime/50"
            >
              <dt className="font-sans text-sm font-semibold tracking-wide text-paper sm:text-base">{item.question}</dt>
              <dd className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">{item.answer}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="home-cta flex flex-col gap-3 rounded-2xl border border-lime/30 p-6 sm:flex-row sm:p-8">
        <Link href="/signup" className="btn btn-primary min-h-[48px] w-full justify-center px-6 sm:w-auto">
          Create account
        </Link>
        <Link href="/docs" className="btn btn-ghost min-h-[48px] w-full justify-center px-5 sm:w-auto">
          Security
        </Link>
      </div>
    </div>
  );
}

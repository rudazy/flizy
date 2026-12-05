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
    <div className="fade-up mx-auto max-w-3xl space-y-8">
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

      <div>
        <p className="text-xs uppercase tracking-[0.18em] text-gold">Guide</p>
        <h1 className="mt-3 font-sans text-3xl tracking-wide text-paper sm:text-4xl">
          How to use Flizy
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted sm:text-base">
          One clean guide for every country. Setup on the website. Everyday sends on WhatsApp or
          Telegram, whichever you already use.
        </p>
      </div>

      <HowToCallBot />

      <section id="discord" className="scroll-mt-24 space-y-4" aria-labelledby="discord-heading">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-gold">Discord</p>
          <h2 id="discord-heading" className="mt-2 font-sans text-2xl tracking-wide text-paper">
            Flizy on Discord
          </h2>
        </div>
        <p className="max-w-xl text-sm leading-relaxed text-muted sm:text-base">
          Add Flizy to a server, or to your own Discord account to use it in any server and in your
          DMs. You use it with slash commands such as /send and /balance, and only you see your
          commands and the replies: nobody else in the channel does.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <a href="/api/discord/add?to=server" target="_blank" rel="noreferrer" className="btn btn-ghost w-full justify-center sm:w-auto">
            Add to a server
          </a>
          <a href="/api/discord/add?to=account" target="_blank" rel="noreferrer" className="btn btn-ghost w-full justify-center sm:w-auto">
            Add to my Discord
          </a>
        </div>
        <p className="max-w-xl text-xs leading-relaxed text-muted sm:text-sm">
          Then link your Flizy account: in Discord, use /link with a code from Account, Chat apps, or
          sign in with Discord under Account, Platforms and you are linked already.
        </p>
        <div className="max-w-xl rounded-md border border-border bg-ink/40 px-4 py-3">
          <h3 className="font-sans text-sm tracking-wide text-paper">Keep Flizy in one channel</h3>
          <p className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">
            For server admins who want Flizy&apos;s commands in a single channel, apart from other
            bots:
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-muted sm:text-sm">
            <li>Open Server Settings, then Integrations, then Flizy.</li>
            <li>Under Channels, turn off All Channels and add the one you want, such as #flizy.</li>
            <li>To go further, limit it to certain roles there too.</li>
          </ol>
          <p className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">
            This keeps the command list tidy. Replies are private wherever Flizy is used. People who
            added Flizy to their own account can still use it anywhere.
          </p>
        </div>
      </section>

      <section className="space-y-4" aria-labelledby="faq-heading">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-gold">FAQ</p>
          <h2 id="faq-heading" className="mt-2 font-sans text-2xl tracking-wide text-paper">
            Common questions
          </h2>
        </div>
        <dl className="space-y-3">
          {FLIZY_FAQ.map((item, index) => (
            <div
              key={item.question}
              id={faqAnchor(index)}
              className="scroll-mt-24 rounded-md border border-border bg-ink/40 px-4 py-3"
            >
              <dt className="font-sans text-sm tracking-wide text-paper">{item.question}</dt>
              <dd className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">{item.answer}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Link href="/signup" className="btn btn-primary w-full justify-center sm:w-auto">
          Create account
        </Link>
        <Link href="/docs" className="btn btn-ghost w-full justify-center sm:w-auto">
          Security
        </Link>
      </div>
    </div>
  );
}

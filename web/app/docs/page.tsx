import type { Metadata } from 'next';
import Link from 'next/link';
import { StructuredData, breadcrumbJsonLd } from '../../components/StructuredData';
import { pageMetadata } from '../../lib/seo';
import { localTitle } from '../../lib/i18n/server';
import { siteOrigin } from '../../lib/siteOrigin';
import { featureOn, type Feature } from '../../lib/features.ts';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'WhatsApp & Telegram crypto commands | Flizy',
    tabTitle: await localTitle('title.docs'),
    description:
      'Send money by phone number, email or username, from WhatsApp, Telegram or the web.',
    path: '/docs',
  });
}

/** A row naming a paused feature (web/lib/features.ts) is listed only while it is on. */
const CMD_GROUPS: Array<{
  title: string;
  blurb: string;
  rows: Array<{ wa: string; tg: string; meaning: string; feature?: Feature }>;
}> = [
  {
    title: 'Pay someone',
    blurb:
      'Nothing leaves until you confirm. Trusted names are managed on the site only. ' +
      'send, pay, transfer and give all mean the same thing, and the name can come first.',
    rows: [
      {
        wa: 'send 0.01 to john',
        tg: '/send 0.01 to john',
        meaning: 'Pay a trusted name you saved on the site',
      },
      {
        wa: 'pay john 0.01',
        tg: '/pay john 0.01',
        meaning: 'Same thing — name first also works, with send, pay, transfer or give',
      },
      {
        wa: 'send all flz to john',
        tg: '/send all flz to john',
        meaning: 'Everything you can spend of one asset (ETH if none is named). Savings stay put, and any fee comes out of the amount',
      },
      {
        wa: 'pay 0.01 to @ludarep',
        tg: '/pay 0.01 to @ludarep',
        meaning: 'Pay a Flizy account by @username (same as scanning their QR)',
      },
      {
        wa: 'pay 0.01 for coffee',
        tg: '/pay 0.01 for coffee',
        meaning: 'Then send their @username or the number under their QR, then confirm',
      },
      {
        wa: 'save',
        tg: 'save',
        meaning: 'After a first Flizy pay succeeds, save that person as a trusted contact (or skip)',
      },
      {
        wa: 'send 0.01 ETH to +234 708 043 7343',
        tg: '/send 0.01 ETH to +234 708 043 7343',
        meaning:
          'Hold for a phone until they claim. The country code is required. Spaces and dashes are fine, and all three forms are the same number. A saved country code is optional and fills one in on a send.',
      },
      {
        wa: 'send 0.01 to @user on github',
        tg: '/send 0.01 to @user on github',
        meaning: 'Hold for that GitHub account until they claim',
      },
      {
        wa: 'send 0.01 to 123… on discord',
        tg: '/send 0.01 to 123… on discord',
        meaning:
          'Hold for Discord. Prefer user id (Settings → Advanced → Developer Mode → right-click → Copy User ID). Handles work only after they link Discord on Flizy — Discord has no public name lookup.',
      },
      {
        wa: 'send 0.01 to @user on x',
        tg: '/send 0.01 to @user on x',
        meaning: 'Hold for that X account until they claim',
      },
      {
        wa: 'send 10 FLZ to john',
        tg: '/send 10 FLZ to john',
        meaning: 'Send FLZ to a trusted name (when you hold FLZ)',
      },
      {
        wa: 'send 10 FLZ to @user on telegram',
        tg: '/send 10 FLZ to @user on telegram',
        meaning: 'Hold FLZ for that Telegram account until they claim (same as ETH holds)',
      },
      {
        wa: 'nft send giwaforge 1842 to @bob on telegram',
        tg: '/nft send giwaforge 1842 to @bob on telegram',
        meaning: 'Hold a listed NFT until they claim (same escrow as ETH/FLZ). Collections studio is not this command.',
      },
      {
        wa: 'mint 1 giwaforge',
        tg: '/mint 1 giwaforge',
        meaning: 'Mint one test NFT to your Flizy wallet. One per wallet. No ETH needed in chat. "mint 1 giwaforge nft" is the same.',
        feature: 'nftMint',
      },
      {
        wa: 'accept offer',
        tg: '/accept offer',
        meaning:
          'List the open offers on your NFTs, numbered. Reply with a number to see the price, the 2% Flizy fee, the royalty and what you receive, then CONFIRM to sell.',
        feature: 'nftMarket',
      },
      { wa: 'confirm', tg: 'confirm or tap Confirm', meaning: 'Approve the plan' },
      { wa: 'cancel', tg: 'cancel', meaning: 'Abort the pending plan' },
    ],
  },
  {
    title: 'Receive & ask',
    blurb: 'Claims and requests use phone or linked platforms — not random addresses from chat.',
    rows: [
      {
        wa: 'claim',
        tg: '/claim',
        meaning: 'Receive money held for your phone or linked GitHub',
      },
      {
        wa: 'cancel claims',
        tg: '/claims or cancel claims',
        meaning: 'Cancel holds you sent (while still pending)',
      },
      {
        wa: 'request 0.01 from +234 708 043 7343',
        tg: '/request 0.01 from +234 708 043 7343',
        meaning: 'Ask someone for money. A phone needs its country code.',
      },
      {
        wa: 'pay',
        tg: '/pay',
        meaning: 'Pay a request addressed to you. On its own, pay always means this — with an amount it is a send',
      },
      {
        wa: 'requests',
        tg: '/requests',
        meaning: 'See or cancel open requests you made',
      },
      {
        wa: '—',
        tg: '/phone',
        meaning: 'Telegram only: share your number once so phone claims can find you',
      },
    ],
  },
  {
    title: 'Split & collect',
    blurb:
      'A split turns one bill into one request per person, and you are counted in the division ' +
      'without being asked for your own share. A pot is named first and paid into later, so it ' +
      'suits money with no fixed list of people. Money from either lands in your wallet as it ' +
      'arrives; nothing is held.',
    rows: [
      {
        wa: 'split 0.03 with @ada @kemi for dinner',
        tg: '/split 0.03 with @ada @kemi for dinner',
        meaning:
          'Three ways including you: two requests go out at 0.01 each, and your 0.01 is simply yours to cover',
      },
      {
        wa: 'requests',
        tg: '/requests',
        meaning: 'How the bill stands — who has paid, who declined, who is still open',
      },
      {
        wa: 'remind',
        tg: '/remind',
        meaning: 'Nudge whoever still owes. Once every few hours per person, not more',
      },
      {
        wa: 'decline',
        tg: '/decline',
        meaning: 'Refuse a request addressed to you. The person who asked is told; no money moves',
      },
      {
        wa: '0.01',
        tg: '0.01',
        meaning: 'Reply with an amount instead of confirm to pay part of a request now',
      },
      {
        wa: 'collect 5 for rent',
        tg: '/collect 5 for rent',
        meaning: 'Open a pot with a goal and share the code. Leave the amount out for no goal',
      },
      {
        wa: 'pay pot k7m2q4 1.5',
        tg: '/pay pot k7m2q4 1.5',
        meaning: "Pay into someone else's pot using the code they shared",
      },
      {
        wa: 'pots',
        tg: '/pots',
        meaning: 'Your pots and what has landed in each. Close one with: close pot CODE',
      },
    ],
  },
  {
    title: 'Account & safety',
    blurb: 'Link once. Lock freezes this chat only — your other apps stay as they are.',
    rows: [
      {
        wa: 'link CODE',
        tg: '/link CODE',
        meaning: 'Connect this chat to your site account (code from dashboard)',
      },
      {
        wa: 'unlink',
        tg: '/unlink',
        meaning: 'Disconnect this chat from Flizy (phone claims stop matching here)',
      },
      { wa: 'me', tg: '/me', meaning: 'Your linked account summary' },
      { wa: 'balance', tg: '/balance', meaning: 'What you have' },
      { wa: 'history', tg: '/history', meaning: 'Recent activity' },
      {
        wa: 'deposit',
        tg: '/deposit',
        meaning: 'How to add funds (full steps on the dashboard)',
      },
      { wa: 'lock', tg: '/lock', meaning: 'Freeze Flizy on this chat' },
      {
        wa: 'unlock',
        tg: '/unlock',
        meaning: 'Sends a link: enter your PIN on Flizy, never in the chat',
      },
      { wa: 'help', tg: '/help', meaning: 'Short guide in chat' },
    ],
  },
  {
    title: 'Optional — trade FLZ',
    blurb: 'Power tools. Fees appear in the plan before you confirm. Liquidity is site-only.',
    rows: [
      { wa: 'buy 100 FLZ', tg: '/buy 100 FLZ', meaning: 'Buy about 100 FLZ — the amount is the token you receive' },
      {
        wa: 'buy 0.01 ETH of FLZ',
        tg: '/buy 0.01 ETH of FLZ',
        meaning: 'Spend exactly 0.01 ETH on FLZ',
      },
      { wa: 'sell 10 FLZ', tg: '/sell 10 FLZ', meaning: 'Sell FLZ for ETH' },
      {
        wa: 'swap 0.01 ETH for FLZ',
        tg: '/swap 0.01 ETH for FLZ',
        meaning: 'Same idea, explicit pair',
      },
      { wa: 'trade 100 FLZ', tg: '/trade 100 FLZ', meaning: 'Asks whether you mean buy or sell' },
      { wa: 'price FLZ', tg: '/price FLZ', meaning: 'Current FLZ price — "flizy FLZ price" works too' },
    ],
  },
];

/**
 * Telegram commands read as root-relative paths, so Googlebot lifts them out of the
 * page text and crawls flizy.app/phone, /me, /balance and the rest, none of which
 * exist. Emitting the slash as its own node leaves the line identical on screen and
 * no bare path in the HTML. Row keys use `wa` alone for the same reason.
 */
function TgCommand({ command }: { command: string }) {
  if (!command.startsWith('/')) return <>{command}</>;
  return (
    <>
      <span>/</span>
      {command.slice(1)}
    </>
  );
}

export default function DocsPage() {
  const origin = siteOrigin();

  return (
    <article className="fade-up mx-auto max-w-3xl space-y-12">
      <StructuredData
        data={breadcrumbJsonLd(origin, [
          { name: 'Home', path: '/' },
          { name: 'Docs', path: '/docs' },
        ])}
      />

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
          <li className="text-paper">Docs</li>
        </ol>
      </nav>

      <div>
        <p className="text-xs uppercase tracking-[0.18em] text-gold">Docs</p>
        <h1 className="mt-3 font-sans text-3xl tracking-wide text-paper md:text-4xl">
          Security &amp; full commands
        </h1>
        <p className="mt-4 text-base leading-relaxed text-muted">
          Flizy makes sending money feel like sending a message. Chat is the everyday surface;
          this page is the full context when you want every command.
        </p>
      </div>

      {/* Security */}
      <section className="space-y-4">
        <h2 className="font-sans text-xl tracking-wide text-paper">Why trusted people</h2>
        <p className="text-base leading-relaxed text-muted">
          Raw wallet addresses only work once you&apos;ve saved them on the site with your password,
          and a new one waits 24 hours before it can receive. In chat, add wallet gives you a
          link, and you finish on the site with your password. A leading flizy still works.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="card p-5">
            <h3 className="font-sans text-base text-lime">On the site</h3>
            <ul className="mt-3 space-y-2 text-sm text-muted">
              <li>Add or remove trusted people</li>
              <li>Set unlock PIN and daily limits</li>
              <li>Link chat apps and platforms (e.g. GitHub)</li>
              <li>Set Flizy @username and language</li>
              <li>See balance, history, pending claims</li>
            </ul>
          </div>
          <div className="card p-5">
            <h3 className="font-sans text-base text-gold">On WhatsApp or Telegram</h3>
            <ul className="mt-3 space-y-2 text-sm text-muted">
              <li>Send, request, claim, pay</li>
              <li>Confirm or cancel a plan</li>
              <li>Check balance and history</li>
              <li>Lock / unlock this chat</li>
              <li>Cannot rewrite trusted list from chat</li>
            </ul>
          </div>
        </div>
        <p className="text-sm leading-relaxed text-muted">
          One engine enforces the rules on every channel. We hide network plumbing (RPC, gas,
          chain IDs) unless you dig into fund or power tools. Money should feel like messaging.
        </p>
      </section>

      <section id="invites" className="space-y-4">
        <h2 className="font-sans text-xl tracking-wide text-paper">Invites</h2>
        <p className="text-base leading-relaxed text-muted">
          Every account with a username gets a personal invite link on Home:
          <span className="text-paper"> flizy.app/i/yourname</span>. Copy it and share it.
          The link is yours alone. It does not move money. Claims you send with invite
          attached end the same way: <span className="text-paper">/claim/…/yourname</span>.
        </p>
        <p className="text-base leading-relaxed text-muted">
          Home Credit is the verified invite count. Account → Profile lists Invite (used your
          link) and Credit. Invite on Home is only the link. Credit goes up by one only after
          they finish all of these:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted">
          <li>Signed up through your invite link (or a claim you sent with invite attached)</li>
          <li>Verified their email and set a Flizy username</li>
          <li>Bound a verified phone on WhatsApp or Telegram</li>
          <li>Completed any confirmed Flizy tx (claim, send, buy, swap, add or remove liquidity)</li>
        </ul>
        <p className="text-base leading-relaxed text-muted">
          Only a failed on-chain receipt is ignored. One phone can only produce one credit,
          even if they unlink and join again. Credit is a recorded number. It is not money,
          it is separate from your wallet balance, and it is not spendable yet.
        </p>
        <p className="text-base leading-relaxed text-muted">
          Account → Pay me is a QR with your @username under it. A scan or that name
          opens pay. Display name shows if you set one. The first time you pay someone,
          Flizy says so before you confirm. After the payment lands, it offers to save
          them so the next send is just their name.
        </p>
        <p className="text-base leading-relaxed text-muted">
          Home has an optional <span className="text-paper">Attach to claims I send</span> checkbox.
          Off by default. When on, new claims you send carry your invite. Opening that claim link
          and creating an account attributes them to you. The money path is unchanged: they can
          still claim without finishing an invite, and a claim still works if the box is off.
        </p>
      </section>

      {/* Commands */}
      <section className="space-y-8">
        <div>
          <h2 className="font-sans text-xl tracking-wide text-paper">All chat commands</h2>
          <p className="mt-2 text-sm text-muted">
            WhatsApp: type the command. A leading flizy still works. Telegram: use a slash
            or the same words. Type <span className="text-paper">help</span> or{' '}
            <span className="text-paper">
              <TgCommand command="/help" />
            </span> in chat for a short everyday guide.
          </p>
        </div>

        {CMD_GROUPS.map((group) => (
          <div key={group.title} className="space-y-3">
            <div>
              <h3 className="font-sans text-base tracking-wide text-lime">{group.title}</h3>
              <p className="mt-1 text-xs text-muted">{group.blurb}</p>
            </div>
            <div className="overflow-x-auto rounded border border-border">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface text-xs uppercase tracking-wide text-muted">
                    <th className="px-3 py-2 font-normal">WhatsApp</th>
                    <th className="px-3 py-2 font-normal">Telegram</th>
                    <th className="px-3 py-2 font-normal">What it does</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.filter((row) => !row.feature || featureOn(row.feature)).map((row) => (
                    <tr key={row.wa} className="border-b border-border last:border-0">
                      <td className="px-3 py-2.5 font-mono text-xs text-paper">{row.wa}</td>
                      <td className="px-3 py-2.5 font-mono text-xs text-paper">
                        <TgCommand command={row.tg} />
                      </td>
                      <td className="px-3 py-2.5 text-muted">{row.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </section>

      <section className="card space-y-3 p-5">
        <h2 className="font-sans text-base text-paper">Setup in three steps</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>Create an account and set your @username on the site</li>
          <li>Add trusted people, unlock PIN, link WhatsApp or Telegram (and GitHub if you want claims)</li>
          <li>
            In chat: send → confirm. Full fund steps live under Wallet → Fund on the dashboard
          </li>
        </ol>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/dashboard" className="btn btn-primary">
          Open dashboard
        </Link>
        <Link href="/how-it-works" className="btn btn-ghost">
          How it works
        </Link>
        <Link href="/signup" className="btn btn-ghost">
          Create account
        </Link>
      </div>
    </article>
  );
}

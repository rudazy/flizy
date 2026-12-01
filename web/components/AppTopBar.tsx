'use client';

import Link from 'next/link';
import { AppDesktopTabs } from './AppBottomNav';
import { useDashboard } from './DashboardProvider';
import { PeopleIcon, RefreshIcon } from './ExploreIcons';
import { NoticeBell } from './NoticeBell';
import { ProfileLink } from './ProfileLink';
import { SearchButton } from './SiteSearch';
import { useLocale } from './LocaleProvider';

type AppTopBarProps = {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  actionHref?: string;
  actionBusy?: boolean;
  /** A people button between search and notifications, opening /people. Explore shows it. */
  people?: boolean;
};

const ICON_BUTTON =
  'hit-44 flex h-[34px] w-[34px] items-center justify-center rounded-[8px] border border-chrome-line bg-chrome-fill text-[#d6d6d6] transition-colors hover:text-white';

export function AppTopBar({
  title,
  actionLabel,
  onAction,
  actionHref,
  actionBusy,
  people = false,
}: AppTopBarProps) {
  const { data } = useDashboard();
  const { t } = useLocale();
  // Who is signed in, by @username, else the display name. Never the email: it
  // is personal, and this line is on every page and in every screenshot.
  const username = data?.account.username;
  const subtitle = username ? `@${username}` : data?.account.display_name || '';

  return (
    <>
      {/*
        The bar runs edge to edge (-mx cancels the page padding) and puts the
        padding back so its content lines up with the page. Between sm and xl the
        page is as wide as the screen, so px-0 there put the F tile and the bell on
        the screen edge and the bell's 44px tap area scrolled the page sideways.
        From xl the centred page leaves a margin, and the bar keeps its wider span.
      */}
      <header className="sticky top-0 z-40 -mx-4 mb-5 bg-ink/90 px-4 pb-3 pt-[max(0.7rem,env(safe-area-inset-top))] backdrop-blur-md sm:-mx-6 sm:px-6 xl:px-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/dashboard"
              className="hit-44 flex h-[33px] w-[33px] shrink-0 items-center justify-center rounded-[7px] border border-[#292a2f] bg-[#111010] font-sans text-[18px] font-bold text-sun no-underline"
              aria-label={t('head.home')}
            >
              F
            </Link>
            <div className="min-w-0">
              <h1 className="truncate font-sans text-[15.5px] font-semibold leading-tight tracking-wide text-[#f5f5f5]">
                {title}
              </h1>
              {username ? (
                <ProfileLink
                  username={username}
                  className="block truncate font-sans text-[12px] leading-snug text-[#9d9d9d] no-underline"
                >
                  @{username}
                </ProfileLink>
              ) : subtitle ? (
                <p className="truncate font-sans text-[12px] leading-snug text-[#9d9d9d]">{subtitle}</p>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-[11px]">
            {actionLabel && actionHref ? (
              <a
                href={actionHref}
                className="btn btn-primary shrink-0 !px-3 !py-1.5 text-xs no-underline"
                target={actionHref.startsWith('http') ? '_blank' : undefined}
                rel={actionHref.startsWith('http') ? 'noreferrer' : undefined}
              >
                {actionLabel}
              </a>
            ) : null}
            {actionLabel && onAction ? (
              <button
                type="button"
                className="btn-sun hit-y-44 h-[34px] shrink-0 gap-[8px] rounded-[5px] px-[10px] font-sans text-[11px] font-semibold"
                onClick={onAction}
                disabled={actionBusy}
              >
                <RefreshIcon size={14} className={actionBusy ? 'animate-spin' : undefined} />
                {actionLabel}
              </button>
            ) : null}
            <SearchButton className={ICON_BUTTON} />
            {people ? (
              <Link href="/people" aria-label={t('head.findPeople')} className={`${ICON_BUTTON} no-underline`}>
                <PeopleIcon size={16} />
              </Link>
            ) : null}
            <NoticeBell className={ICON_BUTTON} />
          </div>
        </div>
        <div className="mt-3 hidden md:block">
          <AppDesktopTabs />
        </div>
      </header>
    </>
  );
}

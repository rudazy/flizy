'use client';

import { AppTopBar } from '../../../components/AppTopBar';
import {
  AppPage,
  AppSlideNav,
  useSlide,
} from '../../../components/AppSection';
import { ActivityPanels } from '../../../components/ActivityPanels';
import { useDashboard } from '../../../components/DashboardProvider';
import { WalletBalances } from '../../../components/WalletBalances';
import { WalletScan } from '../../../components/WalletScan';
import { FaucetPanel } from '../../../components/FaucetPanel';
import { HistoryIcon, PlusCircleIcon, ScanIcon, WalletIcon } from '../../../components/ExploreIcons';
import { useLocale } from '../../../components/LocaleProvider';

/**
 * Balances, History, Fund, Scan. History sits second because it is this
 * account's day-grouped list. Scan is every Flizy account, over a range.
 */
const SLIDES = ['balances', 'history', 'fund', 'scan'] as const;

export default function WalletPage() {
  const { data, refreshing, refreshAll } = useDashboard();
  const [slide, setSlide] = useSlide(SLIDES, 'balances');
  const { t, locale } = useLocale();

  if (!data) return null;

  const nav = [
    { id: 'balances', label: t('wallet.balances'), icon: <WalletIcon size={15} /> },
    { id: 'history', label: t('nav.history'), icon: <HistoryIcon size={15} /> },
    { id: 'fund', label: t('wallet.fund'), icon: <PlusCircleIcon size={15} /> },
    { id: 'scan', label: t('wallet.scan'), icon: <ScanIcon size={15} /> },
  ];

  return (
    <AppPage lang={locale}>
      <AppTopBar
        title={t('nav.wallet')}
        actionLabel={t('common.refresh')}
        onAction={refreshAll}
        actionBusy={refreshing}
      />

      {/* The top bar keeps its own bottom margin; the tabs sit closer under it here. */}
      <div className="!-mt-[15px]">
        <AppSlideNav items={nav} activeId={slide} onSelect={setSlide} variant="tabs" />
      </div>

      {slide === 'balances' ? <WalletBalances /> : null}

      {/*
        The same panels the History tab renders, from one component, so the two
        surfaces cannot drift. No Wallet link in the empty state here: it would
        point at the page already on screen.
      */}
      {slide === 'history' ? <ActivityPanels showWalletLink={false} /> : null}

      {slide === 'fund' ? <FaucetPanel /> : null}

      {slide === 'scan' ? <WalletScan /> : null}
    </AppPage>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AppTopBar } from '../../../components/AppTopBar';
import { AppPage } from '../../../components/AppSection';
import { PayIdentity } from '../../../components/PayIdentity';
import { MerchantRequests } from '../../../components/MerchantRequests';
import { StoreIcon } from '../../../components/ExploreIcons';
import { useDashboard } from '../../../components/DashboardProvider';
import { useLocale } from '../../../components/LocaleProvider';
import type { BusinessProfile } from '../../../lib/businessProfileFields';
import type { MessageKey } from '../../../lib/i18n/messages';

/**
 * The merchant hub (Merchant Mode). Slice 2: the receive screen. The business
 * name, logo and category over the account's pay QR, account number,
 * username and pay link, with a share button (components/PayIdentity.tsx).
 * The QR encodes /pay/c/{code}, the account's identity, never a wallet
 * address. Slice 3 adds order requests (components/MerchantRequests.tsx);
 * sales join this page in a later slice.
 *
 * Business off: a pointer to Account > Business, where it is turned on.
 */

const CARD = 'rounded-[14px] border border-[#232323] bg-[#101010]';

export default function BusinessHubPage() {
  const { data } = useDashboard();
  const { t, locale } = useLocale();
  const tRef = useRef(t);
  tRef.current = t;
  const isBusiness = Boolean(data?.account?.is_business);
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isBusiness) return;
    let live = true;
    fetch('/api/account/business', { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!live) return;
        if (!res.ok || !body.profile) setError(tRef.current('business.hub.errLoad'));
        else setProfile(body.profile as BusinessProfile);
      })
      .catch(() => live && setError(tRef.current('business.hub.errLoad')));
    return () => {
      live = false;
    };
  }, [isBusiness]);

  const pay = data?.pay;

  return (
    <AppPage lang={locale}>
      <AppTopBar title={t('business.hub.title')} />

      {!isBusiness ? (
        <div className={`${CARD} grid gap-3 p-4`}>
          <p className="m-0 text-sm text-paper">{t('business.hub.off')}</p>
          <Link href="/dashboard/account?s=business" className="btn btn-primary w-full no-underline">
            {t('business.hub.turnOn')}
          </Link>
        </div>
      ) : (
        <>
          <div className={`${CARD} flex items-center gap-4 p-4`}>
            <div className="flex h-[64px] w-[64px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] border border-sun/30 bg-[#100e08] text-sun">
              {profile?.logoUrl ? <img src={profile.logoUrl} alt="" className="h-full w-full object-cover" /> : <StoreIcon size={28} />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="m-0 break-words font-sans text-[20px] font-semibold leading-tight text-paper">
                {profile?.name || (profile ? t('business.hub.noName') : '')}
              </p>
              {profile?.category ? (
                <p className="m-0 mt-0.5 text-[13px] text-[#bdb6ab]">{t(`business.category.${profile.category}` as MessageKey)}</p>
              ) : null}
              <Link href="/dashboard/account?s=business" className="mt-1 inline-block text-[13px] text-sun no-underline">
                {t('business.hub.editProfile')}
              </Link>
            </div>
          </div>
          {error ? <div className="alert alert-error text-sm">{error}</div> : null}

          <div className="grid gap-1 px-1">
            <h2 className="m-0 font-sans text-[18px] font-semibold text-paper">{t('business.hub.receive')}</h2>
            <p className="m-0 text-[13px] leading-relaxed text-[#bdb6ab]">{t('business.hub.receiveText')}</p>
          </div>
          {pay ? (
            <PayIdentity url={pay.url} qrUrl={pay.qrUrl} code={pay.code} username={pay.username} shareName={profile?.name || null} />
          ) : (
            <div className={`${CARD} p-4`}>
              <p className="m-0 text-sm text-paper">{t('business.hub.noPayId')}</p>
            </div>
          )}

          <MerchantRequests businessName={profile?.name || null} />
        </>
      )}
    </AppPage>
  );
}

'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useLocale } from './LocaleProvider';
import { StoreIcon } from './ExploreIcons';
import { DATE_LOCALE } from '../lib/locale';
import type { MessageKey } from '../lib/i18n/messages';
import type { PublicBusiness } from '../lib/businessProfileFields';

/**
 * A merchant's payment request, as the customer sees it (/pay/o/{token}).
 * Every line from the merchant (name, reference, description) is shown as
 * text, never as markup. "No fee": the customer pays exactly the amount. Paying
 * opens the request's checkout, which pays and verifies it like every Flizy
 * checkout.
 */

export type RequestPageData = {
  status: 'pending' | 'partly_paid' | 'processing' | 'paid' | 'expired' | 'cancelled' | 'failed';
  amount: string;
  received: string;
  assetLabel: string;
  reference: string | null;
  description: string | null;
  expiresAt: string;
  checkoutId: string;
};

const CARD = {
  background:
    'radial-gradient(90% 32% at 50% 0%, rgba(92, 68, 16, 0.5) 0%, rgba(12, 11, 10, 0) 68%), radial-gradient(80% 24% at 50% 100%, rgba(70, 50, 12, 0.28) 0%, rgba(12, 11, 10, 0) 70%), #0c0b0a',
};

export function MerchantRequestView({ request, business, network }: { request: RequestPageData | null; business: PublicBusiness | null; network: string }) {
  const { t, locale } = useLocale();
  if (!request) {
    return (
      <div lang={locale} className="mx-auto w-full max-w-[460px]">
        <div className="rounded-[22px] border border-[#4a3b1c] px-4 py-6" style={CARD}>
          <p className="m-0 font-sans text-[15px] text-[#e0b070]">{t('req.notFound')}</p>
        </div>
      </div>
    );
  }
  const open = request.status === 'pending' || request.status === 'partly_paid';
  const deadline = new Date(request.expiresAt).toLocaleString(DATE_LOCALE[locale], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const statusText =
    request.status === 'partly_paid'
      ? t('req.status.partly_paid', { received: request.received, amount: request.amount, asset: request.assetLabel })
      : t(`req.status.${request.status}` as MessageKey);

  return (
    <div lang={locale} className="fade-up mx-auto w-full max-w-[460px]">
      <div className="rounded-[22px] border border-[#4a3b1c] px-4 py-6 shadow-[0_28px_80px_rgba(0,0,0,0.5)] sm:px-5" style={CARD}>
        <p className="m-0 font-sans text-[11px] font-semibold uppercase tracking-[0.28em] text-sun">{t('req.kicker')}</p>

        <div className="mt-4 flex items-center gap-3.5">
          <span className="flex h-[56px] w-[56px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] border border-sun/40 bg-[#14110a] text-sun">
            {business?.logoUrl ? <img src={business.logoUrl} alt="" className="h-full w-full object-cover" /> : <StoreIcon size={26} />}
          </span>
          <div className="min-w-0">
            <p className="m-0 font-sans text-[12px] text-[#9a958c]">{t('req.from')}</p>
            <h1 className="m-0 break-words font-sans text-[22px] font-bold leading-tight text-white">{business?.name || t('business.payChip')}</h1>
          </div>
        </div>

        <dl className="m-0 mt-5 overflow-hidden rounded-[16px] border border-[#2a2a2e] bg-[#101011]">
          <Row label={t('req.amount')}>
            <span className="font-sans text-[26px] font-bold text-white">
              {request.amount} {request.assetLabel}
            </span>
            <span className="mt-1 block font-sans text-[13px] text-[#3ddc84]">{t('req.noFee')}</span>
          </Row>
          {request.reference ? <Row label={t('req.reference')}>{request.reference}</Row> : null}
          {request.description ? <Row label={t('req.for')}>{request.description}</Row> : null}
          <Row label="" last>
            <span className={open ? 'text-paper' : 'text-[#e0b070]'}>{statusText}</span>
            {open ? <span className="mt-1 block text-[13px] text-[#9a958c]">{t('req.expires', { date: deadline })}</span> : null}
          </Row>
        </dl>

        {open ? (
          <div className="mt-4 grid gap-2">
            <p className="m-0 font-sans text-[13px] leading-relaxed text-[#b7b1a8]">{t('req.noFeeNote')}</p>
            <Link
              href={`/checkout/${request.checkoutId}`}
              className="btn-sun flex h-[54px] items-center justify-center rounded-[14px] font-sans text-[16px] font-semibold no-underline"
            >
              {t('req.pay', {
                amount: request.status === 'partly_paid' ? remainder(request.amount, request.received) : request.amount,
                asset: request.assetLabel,
              })}
            </Link>
          </div>
        ) : (
          <p className="m-0 mt-4 font-sans text-[13px] text-[#9a958c]">{t('req.closedNote')}</p>
        )}

        <p className="m-0 mt-5 font-sans text-[12px] text-[#9a958c]">{t('req.testnet', { network })}</p>
      </div>
    </div>
  );
}

/** What is still owed, as a decimal with the asset's places (tUSD: 6). */
function remainder(amount: string, received: string): string {
  const scale = 1_000_000n;
  const toUnits = (s: string) => {
    const [w, f = ''] = s.split('.');
    return BigInt(w || '0') * scale + BigInt((f + '000000').slice(0, 6));
  };
  const left = toUnits(amount) - toUnits(received);
  if (left <= 0n) return '0';
  const whole = left / scale;
  const frac = (left % scale).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function Row({ label, children, last = false }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <div className={`grid gap-1 px-4 py-3 ${last ? '' : 'border-b border-[#26262a]'}`}>
      {label ? <dt className="font-sans text-[12px] text-[#9a958c]">{label}</dt> : null}
      <dd className="m-0 break-words font-sans text-[15px] text-[#e9e4da]">{children}</dd>
    </div>
  );
}

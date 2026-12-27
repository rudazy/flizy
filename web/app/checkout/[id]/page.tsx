import type { Metadata } from 'next';
import { getSupabase } from '../../../lib/supabase';
import { pageMetadata } from '../../../lib/seo';
import { loadCheckout } from '../../../lib/checkout.ts';
import { PAYOUT_ASSETS, plainAmount } from '../../../lib/apiPayouts.ts';
import { ExternalWalletProvider } from '../../../components/ExternalWalletProvider';
import { CheckoutPay } from '../../../components/CheckoutPay';
import { CheckoutAccountPay } from '../../../components/CheckoutAccountPay';
import { getAccountIdFromCookie } from '../../../lib/cookies';
import { checkoutChatLinks } from '../../../lib/checkoutChat.ts';
import { serverT } from '../../../lib/i18n/server';

/**
 * A Flizy Pay API checkout: a platform's customer pays it from any wallet, or
 * from their Flizy wallet when signed in or in chat, straight to the platform's
 * wallet (web/lib/checkout.ts). Every way pays what is still due. Never indexed.
 * A checkout that is paid, expired or unknown, or whose platform Flizy paused,
 * says so and offers nothing to pay. Written in the visitor's UI language.
 */

type Props = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { id } = await props.params;
  return pageMetadata({ title: 'Checkout on Flizy', tabTitle: (await serverT()).t('title.checkout'), description: 'Pay this checkout from your wallet.', path: `/checkout/${id || ''}`, noindex: true });
}

export default async function CheckoutPage(props: Props) {
  const { id } = await props.params;
  const { locale, t } = await serverT();
  let view: Awaited<ReturnType<typeof loadCheckout>> = null;
  if (UUID.test(String(id || ''))) {
    try {
      view = await loadCheckout(getSupabase(), id);
    } catch {
      view = null;
    }
  }
  if (!view) {
    return (
      <div lang={locale} className="fade-up mx-auto max-w-md space-y-4">
        <h1 className="font-sans text-3xl tracking-wide text-paper">{t('checkout.notFound')}</h1>
        <p className="text-sm text-muted">{t('checkout.notFoundText')}</p>
      </div>
    );
  }

  const open = view.state === 'accepted' && Date.parse(view.expiresAt) > Date.now();
  // A platform Flizy paused takes no new payments here, whatever its links say.
  const payable = open && view.platformEnabled;
  const paid = view.state === 'submitted' || view.state === 'confirmed';
  const back = view.returnUrl ? new URL(view.returnUrl) : null;
  // A signed-in Flizy user other than the platform itself may pay from their Flizy wallet.
  const accountId = payable ? await getAccountIdFromCookie().catch(() => null) : null;
  // What is still due: the whole amount, or the rest after a partial payment.
  const due = plainAmount(view.amountUnits - view.receivedUnits, PAYOUT_ASSETS[view.asset].decimals);
  const chat = payable ? checkoutChatLinks(view.id) : { telegram: null, whatsapp: null };
  const platform = view.platformName;
  const unit = view.assetLabel;

  return (
    <div lang={locale} className="fade-up mx-auto max-w-md space-y-5">
      <div className="card space-y-2 p-6">
        <p className="m-0 text-xs uppercase tracking-[0.18em] text-muted">{t('checkout.for', { platform })}</p>
        <p className="m-0 font-sans text-3xl tracking-wide text-paper">
          {view.amount} {view.assetLabel}
        </p>
        {view.received !== '0' && !paid ? (
          <p className="m-0 text-sm text-muted">{t('checkout.receivedSoFar', { amount: view.received, unit })}</p>
        ) : null}
        <p className="m-0 text-xs text-muted">
          {t('checkout.paidOn', { platform, payee: `${view.payee.slice(0, 6)}...${view.payee.slice(-4)}` })}
        </p>
        {view.platformReviewed ? null : (
          // Anyone can create a platform, so its name alone is no proof of who it is.
          <p className="m-0 text-xs text-[#e0b070]">
            {view.platformOwner ? t('checkout.unreviewed', { owner: `@${view.platformOwner}` }) : t('checkout.unreviewedAnon')}
          </p>
        )}
      </div>

      {paid ? (
        <div className="alert alert-ok text-sm">
          {t('checkout.paid', { platform })}
          {view.overpaid ? ` ${t('checkout.overpaid')}` : ''}
        </div>
      ) : payable ? (
        <div className="space-y-4">
        {accountId && accountId !== view.platformAccountId ? (
          <div className="card space-y-3 p-6">
            <p className="m-0 text-xs uppercase tracking-[0.18em] text-muted">{t('checkout.withAccount')}</p>
            <CheckoutAccountPay id={view.id} amount={due} assetLabel={view.assetLabel} platformName={view.platformName} />
          </div>
        ) : null}
        {chat.telegram || chat.whatsapp ? (
          <div className="card space-y-3 p-6">
            <p className="m-0 text-xs uppercase tracking-[0.18em] text-muted">{t('checkout.inChat')}</p>
            <p className="m-0 text-sm text-muted">{t('checkout.inChatText', { amount: due, unit })}</p>
            <div className={`grid gap-2.5 ${chat.telegram && chat.whatsapp ? 'sm:grid-cols-2' : ''}`}>
              {chat.telegram ? (
                <a href={chat.telegram} target="_blank" rel="noreferrer noopener" className="btn btn-ghost w-full py-3 text-sm no-underline">
                  {t('checkout.payTelegram')}
                </a>
              ) : null}
              {chat.whatsapp ? (
                <a href={chat.whatsapp} target="_blank" rel="noreferrer noopener" className="btn btn-ghost w-full py-3 text-sm no-underline">
                  {t('checkout.payWhatsApp')}
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
        <ExternalWalletProvider eager>
          <CheckoutPay
            id={view.id}
            amount={due}
            assetLabel={view.assetLabel}
            asset={view.asset}
            decimals={PAYOUT_ASSETS[view.asset].decimals}
            payee={view.payee as `0x${string}`}
            invoiceId={view.invoiceId as `0x${string}`}
            token={view.token as `0x${string}` | null}
            platformName={view.platformName}
            receiver={view.receiver}
          />
        </ExternalWalletProvider>
        </div>
      ) : open ? (
        <div className="alert text-sm">{t('checkout.unavailable')}</div>
      ) : (
        <div className="alert text-sm">{t('checkout.expired')}</div>
      )}

      {back ? (
        <a href={back.toString()} rel="noreferrer noopener" className="block text-center text-sm text-sun no-underline hover:opacity-80">
          {t('checkout.back', { host: back.host })}
        </a>
      ) : null}
    </div>
  );
}

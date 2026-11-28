'use client';

import { useEffect, useState } from 'react';
import { PAYMENT_RECEIVER, PAYMENT_RECEIVER_ABI, PAYMENT_RECEIVER_CHAIN } from '../lib/paymentReceiver';
import { useExternalWallet } from './ExternalWalletProvider';
import { giwaClients, walletErrorText } from '../lib/walletChain';
import { useLocale } from './LocaleProvider';

/**
 * Pay a Flizy Pay API checkout from any wallet, through the site's one wallet
 * connector (components/ExternalWalletProvider.tsx). The amount, asset and
 * invoice id are the checkout's, never typed. The payment goes through
 * FlizyPaymentReceiver straight to the platform's wallet; the page then hands
 * the transaction to the server, which believes only the receipt
 * (web/lib/checkout.ts), and follows the checkout until it settles. Closing
 * the page loses nothing: Flizy also finds the payment in the chain's logs.
 */

type Props = {
  id: string;
  amount: string;
  assetLabel: string;
  asset: 'ETH' | 'FLZ' | 'TUSD';
  decimals: number;
  payee: `0x${string}`;
  invoiceId: `0x${string}`;
  token: `0x${string}` | null;
  platformName: string;
};

type Status = { state: string; received: string; overpaid: boolean };

export function CheckoutPay(p: Props) {
  const [step, setStep] = useState<'idle' | 'connecting' | 'approving' | 'paying' | 'checking' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  const [done, setDone] = useState<Status | null>(null);
  const wallet = useExternalWallet();
  const { t } = useLocale();
  const [browserWallet, setBrowserWallet] = useState(false);
  useEffect(() => setBrowserWallet(Boolean((window as unknown as { ethereum?: unknown }).ethereum)), []);
  const canPay = wallet != null && (wallet.via === 'privy' || browserWallet);

  async function follow(txHash: string): Promise<Status> {
    for (let i = 0; i < 40; i += 1) {
      const res = await fetch(`/api/checkout/${p.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ txHash }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<Status> & { error?: string };
      if (res.status === 202) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (!res.ok) throw new Error(body.error || t('ext.errCheck'));
      return { state: String(body.state || ''), received: String(body.received || ''), overpaid: body.overpaid === true };
    }
    throw new Error(t('checkout.errSlow'));
  }

  async function pay() {
    if (!wallet || !canPay) return;
    setMsg('');
    try {
      setStep('connecting');
      const account = wallet.address ?? (await wallet.connect());
      if (!account) throw new Error(t('ext.errNoWallet'));
      const provider = await wallet.provider();
      if (!provider) throw new Error(t('ext.errReconnect'));
      const { wallet: signer, reader, viem } = await giwaClients(provider, account);
      const units = viem.parseUnits(p.amount, p.decimals);
      const receiver = PAYMENT_RECEIVER as `0x${string}`;

      let txHash: `0x${string}`;
      if (p.asset === 'ETH') {
        setStep('paying');
        txHash = await signer.writeContract({ address: receiver, abi: PAYMENT_RECEIVER_ABI, functionName: 'payNative', args: [p.invoiceId, p.payee], value: units });
      } else {
        if (!p.token) throw new Error(t('checkout.errToken', { unit: p.assetLabel }));
        const allowed = await reader.readContract({ address: p.token, abi: viem.erc20Abi, functionName: 'allowance', args: [account, receiver] });
        if (allowed < units) {
          // Approves this one amount only, never an open-ended allowance.
          setStep('approving');
          const approval = await signer.writeContract({ address: p.token, abi: viem.erc20Abi, functionName: 'approve', args: [receiver, units] });
          await reader.waitForTransactionReceipt({ hash: approval });
        }
        setStep('paying');
        txHash = await signer.writeContract({ address: receiver, abi: PAYMENT_RECEIVER_ABI, functionName: 'payToken', args: [p.invoiceId, p.token, p.payee, units] });
      }
      setStep('checking');
      setDone(await follow(txHash));
    } catch (err) {
      setMsg(walletErrorText(err, t('pay.errPay')));
      setStep('error');
    }
  }

  if (done) {
    const settled = done.state === 'confirmed';
    return (
      <div className={settled ? 'alert alert-ok text-sm' : 'alert text-sm'}>
        {settled
          ? t('checkout.paidTo', { amount: p.amount, unit: p.assetLabel, platform: p.platformName })
          : t('checkout.partial', { amount: done.received, unit: p.assetLabel })}
      </div>
    );
  }

  const busy = step === 'connecting' || step === 'approving' || step === 'paying' || step === 'checking';
  const payLabel = t('checkout.pay', { amount: p.amount, unit: p.assetLabel });
  const label = {
    idle: payLabel,
    connecting: t('ext.connecting'),
    approving: t('ext.approve', { unit: p.assetLabel }),
    paying: t('ext.confirm'),
    checking: t('ext.checking'),
    error: payLabel,
  }[step];

  return (
    <div className="space-y-3">
      {canPay ? (
        <>
          <button type="button" className="btn btn-primary w-full py-3" disabled={busy} onClick={() => void pay()}>
            {label}
          </button>
          <p className="m-0 text-xs text-muted">
            {t('ext.paysOn', { chain: PAYMENT_RECEIVER_CHAIN.name, handle: p.platformName })}
            {p.asset !== 'ETH' ? ` ${t('ext.approveFirst', { amount: p.amount, unit: p.assetLabel })}` : ''}
          </p>
        </>
      ) : (
        <p className="m-0 text-sm text-muted">{t('checkout.openInWallet')}</p>
      )}
      {msg ? (
        <div className="alert alert-error text-sm" role="alert">
          {msg}
        </div>
      ) : null}
    </div>
  );
}

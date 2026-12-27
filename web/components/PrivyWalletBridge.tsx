'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PrivyProvider, useConnectWallet, useWallets, type PrivyClientConfig } from '@privy-io/react-auth';
import type { EIP1193Provider } from 'viem';
import { GIWA } from '../lib/walletChain';
import { asAddress, rememberOff, wasTurnedOff, type ExternalWallet } from './externalWalletShared';

/**
 * Privy's connect-wallet modal: MetaMask, Coinbase, Rabby and WalletConnect,
 * so phones work too. Privy is used for the connection only; nobody logs in
 * to Privy here, and Flizy never holds the wallet's key.
 *
 * Loaded on demand by ExternalWalletProvider (it is most of the site's
 * JavaScript), and rendered beside the page rather than around it, so loading
 * it never remounts what the visitor is looking at. It reports the wallet up
 * through onChange instead of providing a context of its own.
 */

const privyConfig: PrivyClientConfig = {
  // Connection only: the site's own login is email and password.
  loginMethods: ['wallet'],
  embeddedWallets: { ethereum: { createOnLogin: 'off' } },
  supportedChains: [
    {
      id: GIWA.id,
      name: GIWA.name,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [GIWA.rpcUrl] } },
      blockExplorers: { default: { name: 'GIWA explorer', url: GIWA.explorerUrl } },
      testnet: true,
    },
  ],
  appearance: {
    theme: 'dark',
    accentColor: '#f7d043',
    walletList: ['detected_wallets', 'metamask', 'coinbase_wallet', 'rainbow', 'wallet_connect'],
  },
  legal: {
    termsAndConditionsUrl: 'https://flizy.app/terms',
    privacyPolicyUrl: 'https://flizy.app/privacy',
  },
};

export default function PrivyWalletBridge({ appId, onChange }: { appId: string; onChange: (wallet: ExternalWallet) => void }) {
  return (
    <PrivyProvider appId={appId} config={privyConfig}>
      <PrivyWallet onChange={onChange} />
    </PrivyProvider>
  );
}

function PrivyWallet({ onChange }: { onChange: (wallet: ExternalWallet) => void }) {
  const { wallets, ready } = useWallets();
  const [off, setOff] = useState(false);
  const pending = useRef<((address: `0x${string}` | null) => void) | null>(null);
  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => {
      rememberOff(false);
      setOff(false);
      pending.current?.(asAddress(wallet.address));
      pending.current = null;
    },
    onError: () => {
      pending.current?.(null);
      pending.current = null;
    },
  });

  useEffect(() => setOff(wasTurnedOff()), []);

  // Outside wallets only: an embedded Privy wallet is never treated as the visitor's own.
  const external = off ? undefined : wallets.find((w) => w.walletClientType !== 'privy');
  const address = asAddress(external?.address);

  const connect = useCallback(
    () =>
      new Promise<`0x${string}` | null>((resolve) => {
        pending.current = resolve;
        connectWallet();
      }),
    [connectWallet]
  );

  const disconnect = useCallback(() => {
    rememberOff(true);
    setOff(true);
    // Not every wallet allows a programmatic disconnect; forgetting it here is what counts.
    try {
      external?.disconnect();
    } catch {
      // Nothing to do: the site has already stopped using it.
    }
  }, [external]);

  const provider = useCallback(async () => (external ? ((await external.getEthereumProvider()) as EIP1193Provider) : null), [external]);

  const value = useMemo<ExternalWallet>(
    () => ({ address, ready, via: 'privy', connect, disconnect, provider }),
    [address, ready, connect, disconnect, provider]
  );
  useEffect(() => onChange(value), [value, onChange]);
  return null;
}

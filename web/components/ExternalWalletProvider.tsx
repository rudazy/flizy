'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import type { EIP1193Provider } from 'viem';
import { custodyDoorAppId } from '../lib/custodyDoor';
import {
  asAddress,
  privyConnectedBefore,
  rememberOff,
  wasTurnedOff,
  type BridgeApi,
  type BridgeState,
  type ExternalWallet,
} from './externalWalletShared';

/**
 * A wallet the visitor owns, connected to the site. Not a Flizy account and not
 * a Flizy wallet: Flizy never holds its key, stores its address, or signs for it.
 *
 * Two ways to connect, one interface:
 *   - Privy's connect-wallet modal when NEXT_PUBLIC_PRIVY_APP_ID is set:
 *     MetaMask, Coinbase, Rabby and WalletConnect, so phones work too. Privy is
 *     used for the connection only; nobody logs in to Privy here.
 *   - Otherwise the wallet built into the browser (EIP-1193), as a fallback, so
 *     Connect always works.
 *
 * Privy is most of the site's JavaScript, and most visitors never connect an
 * outside wallet, so it is loaded only when it is needed: at once when this
 * browser connected through it before (so that wallet reconnects as it always
 * did), soon after the page appears where paying with a wallet is the point
 * of the page (eager), and otherwise the first time the visitor asks to
 * connect. It is rendered beside the page, never around it, so loading it does
 * not remount anything (components/PrivyWalletBridge.tsx).
 *
 * Whether the visitor chose to disconnect is remembered in this browser only.
 */

export type { ExternalWallet };

const WalletContext = createContext<ExternalWallet | null>(null);

/** The connected outside wallet. Null outside an ExternalWalletProvider. */
export function useExternalWallet(): ExternalWallet | null {
  return useContext(WalletContext);
}

const PrivyWalletBridge = dynamic(() => import('./PrivyWalletBridge'), { ssr: false });

/** How long a connect waits for Privy to load before it gives up as a back-out. */
const LOAD_TIMEOUT_MS = 20_000;

export function ExternalWalletProvider({ children, eager = false }: { children: ReactNode; eager?: boolean }) {
  const appId = custodyDoorAppId();
  if (!appId) return <BrowserWallet>{children}</BrowserWallet>;
  return (
    <LazyPrivyWallet appId={appId} eager={eager}>
      {children}
    </LazyPrivyWallet>
  );
}

function LazyPrivyWallet({ appId, eager, children }: { appId: string; eager: boolean; children: ReactNode }) {
  const [load, setLoad] = useState(false);
  // Until the first effect has looked at this browser's storage, nothing is known yet.
  const [checked, setChecked] = useState(false);
  // The bridge's address and readiness (state), and its actions (a ref, read at call time).
  const [bridged, setBridged] = useState<BridgeState | null>(null);
  const latest = useRef<BridgeState | null>(null);
  const api = useRef<BridgeApi | null>(null);
  const waiters = useRef<Array<(ready: boolean) => void>>([]);

  useEffect(() => {
    let idle: number | null = null;
    if (!wasTurnedOff() && privyConnectedBefore()) {
      setLoad(true);
    } else if (eager) {
      const start = () => setLoad(true);
      idle =
        typeof window.requestIdleCallback === 'function'
          ? window.requestIdleCallback(start, { timeout: 2_000 })
          : window.setTimeout(start, 1_000);
    }
    setChecked(true);
    return () => {
      if (idle === null) return;
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, [eager]);

  const onState = useCallback((state: BridgeState) => {
    latest.current = state;
    setBridged(state);
    if (state.ready && waiters.current.length) {
      const ready = waiters.current;
      waiters.current = [];
      for (const resolve of ready) resolve(true);
    }
  }, []);

  const connect = useCallback(async () => {
    setLoad(true);
    if (!(latest.current?.ready && api.current)) {
      const loaded = await new Promise<boolean>((resolve) => {
        waiters.current.push(resolve);
        window.setTimeout(() => {
          waiters.current = waiters.current.filter((r) => r !== resolve);
          resolve(false);
        }, LOAD_TIMEOUT_MS);
      });
      if (!loaded) return null;
    }
    return api.current ? api.current.connect() : null;
  }, []);

  const disconnect = useCallback(() => {
    if (api.current) api.current.disconnect();
    else rememberOff(true);
  }, []);

  const provider = useCallback(async () => (api.current ? api.current.provider() : null), []);

  const value = useMemo<ExternalWallet>(
    () => ({
      address: bridged ? bridged.address : null,
      // Not loading Privy means no wallet to wait for; loading it means one may come back.
      ready: bridged ? bridged.ready : checked && !load,
      via: 'privy',
      connect,
      disconnect,
      provider,
    }),
    [bridged, checked, load, connect, disconnect, provider]
  );

  return (
    <WalletContext.Provider value={value}>
      {children}
      {load ? <PrivyWalletBridge appId={appId} onState={onState} api={api} /> : null}
    </WalletContext.Provider>
  );
}

function injected(): EIP1193Provider | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { ethereum?: EIP1193Provider }).ethereum ?? null;
}

function BrowserWallet({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<`0x${string}` | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const eth = injected();
    if (!eth) {
      setReady(true);
      return;
    }
    // A wallet already connected to this site comes back without a prompt,
    // unless the visitor chose to disconnect.
    if (!wasTurnedOff()) {
      eth
        .request({ method: 'eth_accounts' })
        .then((accounts) => setAddress(asAddress((accounts as string[])[0])))
        .catch(() => undefined)
        .finally(() => setReady(true));
    } else {
      setReady(true);
    }
    const onAccounts = (accounts: unknown) => {
      if (wasTurnedOff()) return;
      setAddress(asAddress((accounts as string[])[0]));
    };
    eth.on?.('accountsChanged', onAccounts);
    return () => eth.removeListener?.('accountsChanged', onAccounts);
  }, []);

  const connect = useCallback(async () => {
    const eth = injected();
    if (!eth) return null;
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      const next = asAddress(accounts[0]);
      rememberOff(false);
      setAddress(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const disconnect = useCallback(() => {
    rememberOff(true);
    setAddress(null);
  }, []);

  const provider = useCallback(async () => (address ? injected() : null), [address]);

  const value = useMemo<ExternalWallet>(
    () => ({ address, ready, via: 'browser', connect, disconnect, provider }),
    [address, ready, connect, disconnect, provider]
  );
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

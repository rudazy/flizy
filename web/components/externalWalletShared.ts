import type { EIP1193Provider } from 'viem';

/**
 * Shared by ExternalWalletProvider (always loaded) and PrivyWalletBridge
 * (loaded only when an outside wallet is in play), so neither has to import
 * the other.
 */

export type ExternalWallet = {
  /** The connected address, or null. */
  address: `0x${string}` | null;
  /** True once the connector has finished checking for a wallet already connected. */
  ready: boolean;
  /** Which connector is in use. */
  via: 'privy' | 'browser';
  /** Open the connect flow. Resolves to the address, or null when the visitor backs out. */
  connect: () => Promise<`0x${string}` | null>;
  /** Forget the wallet on this site. */
  disconnect: () => void;
  /** The provider to sign with, or null when nothing is connected. */
  provider: () => Promise<EIP1193Provider | null>;
};

/** What the Privy bridge reports up: plain state, sent only when it changes. */
export type BridgeState = { address: `0x${string}` | null; ready: boolean };

/** The bridge's actions, read at call time from a ref, so they never cause a render. */
export type BridgeApi = Pick<ExternalWallet, 'connect' | 'disconnect' | 'provider'>;

const OFF_KEY = 'flizy.wallet.disconnected';

export function rememberOff(off: boolean) {
  try {
    if (off) window.localStorage.setItem(OFF_KEY, '1');
    else window.localStorage.removeItem(OFF_KEY);
  } catch {
    // Storage can be blocked; the only cost is a wallet that reconnects itself.
  }
}

export function wasTurnedOff(): boolean {
  try {
    return window.localStorage.getItem(OFF_KEY) === '1';
  } catch {
    return false;
  }
}

export function asAddress(value: unknown): `0x${string}` | null {
  const s = String(value || '');
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? (s as `0x${string}`) : null;
}

/**
 * Whether this browser has connected an outside wallet through Privy before.
 * Privy keeps its connection history under "privy:connections" and reconnects
 * from it on load, so only then is Privy worth loading before the visitor asks.
 */
export function privyConnectedBefore(): boolean {
  try {
    const raw = window.localStorage.getItem('privy:connections');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length > 0 : Boolean(parsed);
  } catch {
    return false;
  }
}

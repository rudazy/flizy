'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { track } from '../lib/analytics';
import { TX_EVENT, TX_REFRESH_DELAYS_MS } from '../lib/txSignal';
import type {
  ActivityItem,
  DashboardData,
  HoldingsData,
  LinkCode,
  TransferRow,
  PendingClaimItem,
} from '../lib/dashboardTypes';
import { useLocale } from './LocaleProvider';
import { normalizeLocale, type LocaleCode } from '../lib/locale';
import type { PublicAppearance } from '../lib/appearance';

type DashboardContextValue = {
  data: DashboardData | null;
  history: TransferRow[];
  activity: ActivityItem[];
  /** Unclaimed money addressed to this account. Never mixed into activity. */
  waiting: PendingClaimItem[];
  /** ETH in USD at the mainnet price, for the approximate USD line in History; null when unknown. */
  historyUsdPerEth: number | null;
  holdings: HoldingsData | null;
  /** The last holdings read failed. Balances show a retry, not an endless "Loading". */
  holdingsFailed: boolean;
  error: string;
  /** No Flizy session (the account read said 401). Wallet mode keys off this. */
  signedOut: boolean;
  msg: string;
  setMsg: (m: string) => void;
  busy: string;
  setBusy: (b: string) => void;
  refreshing: boolean;
  load: () => Promise<void>;
  refreshAll: () => Promise<void>;
  /** The chat link code this page minted, held in memory only. */
  linkCode: LinkCode | null;
  /** Mint a link code. Takes the account password; null when refused. */
  generateLink: (password: string) => Promise<LinkCode | null>;
  addTrusted: (input: {
    address: string;
    label: string;
    password: string;
    /** Code from a chat-started add. Carries the address only; the password authorises. */
    ticket?: string;
  }) => Promise<boolean>;
  removeTrusted: (address: string, password: string) => Promise<boolean>;
  setUnlockPin: (pin: string, password: string) => Promise<boolean>;
  setDailyLimit: (limit: number | null, password: string) => Promise<boolean>;
  /** null returns to the app default; "0" asks for the PIN on every payment. */
  setQuickSend: (amountEth: string | null, password: string) => Promise<boolean>;
  /** password is needed to change an existing username, not to set the first. */
  setUsername: (username: string, password?: string) => Promise<boolean>;
  setAccountLocale: (locale: LocaleCode) => Promise<boolean>;
  setDefaultCallingCode: (countryIso: string) => Promise<boolean>;
  setAttachInviteOnClaims: (enabled: boolean) => Promise<boolean>;
  patchAppearance: (appearance: PublicAppearance) => void;
  explorerBase: string;
};

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function useDashboard() {
  const ctx = useContext(DashboardContext);
  if (!ctx) throw new Error('useDashboard must be used within DashboardProvider');
  return ctx;
}

export function DashboardProvider({ children }: { children: ReactNode }) {
  const { setLocale } = useLocale();
  const [data, setData] = useState<DashboardData | null>(null);
  const [history, setHistory] = useState<TransferRow[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [historyUsdPerEth, setHistoryUsdPerEth] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<PendingClaimItem[]>([]);
  const [linkCode, setLinkCode] = useState<LinkCode | null>(null);
  const [holdings, setHoldings] = useState<HoldingsData | null>(null);
  const [holdingsFailed, setHoldingsFailed] = useState(false);
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  /**
   * Account, trusted list and link code only. Split out from load() because the
   * link code has to be re-read on its own: it is single use and can be spent in
   * a chat app while this tab sits open, and re-reading balances and on-chain
   * holdings every time the tab regains focus would be wasteful.
   */
  const loadAccount = useCallback(async (): Promise<DashboardData | null> => {
    const res = await fetch('/api/dashboard');
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'Not logged in');
      setSignedOut(res.status === 401);
      setData(null);
      return null;
    }
    setError('');
    setSignedOut(false);
    setData(json);
    if (json?.account?.locale) {
      setLocale(normalizeLocale(json.account.locale));
    }
    return json as DashboardData;
  }, [setLocale]);

  const load = useCallback(async () => {
    setError('');
    const accountPayload = await loadAccount();
    if (!accountPayload) return;

    // No history/holdings until onboarding gates are clear.
    const hasUser = Boolean(String(accountPayload.account?.username || '').trim());
    if (!accountPayload.account?.email_verified || !hasUser) {
      setHistory([]);
      setActivity([]);
      setWaiting([]);
      setHoldings(null);
      return;
    }

    // A holdings read that fails or never answers is recorded, so the wallet
    // can offer a retry. The last balances read, if any, stay on screen.
    const [histRes, holdRes] = await Promise.all([
      fetch('/api/history'),
      fetch('/api/holdings').catch(() => null),
    ]);
    if (histRes.ok) {
      const h = await histRes.json();
      setHistory(h.transfers || []);
      setActivity(h.activity || []);
      setHistoryUsdPerEth(typeof h.usdPerEth === 'number' ? h.usdPerEth : null);
      setWaiting(h.waiting || []);
    }
    const ho = holdRes && holdRes.ok ? await holdRes.json().catch(() => null) : null;
    if (ho) setHoldings(ho);
    setHoldingsFailed(!ho);
  }, [loadAccount]);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    setMsg('');
    try {
      // Silent on success: the spinning Refresh icon is the feedback, and the
      // figures changing on screen are the result.
      await load();
    } catch {
      setMsg('Could not refresh. Try again.');
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * After a transaction anywhere in the app, read balances and history again,
   * now and twice more, so they move without a Refresh. A newer transaction
   * restarts the schedule rather than stacking a second one.
   */
  useEffect(() => {
    let timers: number[] = [];
    const onTx = () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers = TX_REFRESH_DELAYS_MS.map((ms) => window.setTimeout(() => void load().catch(() => {}), ms));
    };
    window.addEventListener(TX_EVENT, onTx);
    return () => {
      window.removeEventListener(TX_EVENT, onTx);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [load]);

  /**
   * Re-read the account whenever this tab comes back to the front.
   *
   * Linking always leaves the page: you go to WhatsApp or Telegram, spend the
   * code there, and come back. The code on screen is single use, so once it is
   * spent the buttons beside it are pointing at something dead while still
   * looking live. Coming back to the tab is exactly the moment to find out.
   */
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const recheck = () => {
      if (document.visibilityState === 'visible') loadAccount();
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [loadAccount]);

  const generateLink = useCallback(async (password: string) => {
    setBusy('link');
    setMsg('');
    try {
      const res = await fetch('/api/link/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed');
      // Deliberately does not open a chat app. This used to open WhatsApp by
      // itself, which chose the channel for the user: the code is single use, so
      // sending that prefilled message spent it, and the Telegram button beside
      // it was then pointing at a dead code. Let the user pick.
      track('link_code_generated');
      setLinkCode(json as LinkCode);
      return json as LinkCode;
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Failed');
      return null;
    } finally {
      setBusy('');
    }
  }, []);

  const addTrusted = useCallback(
    async (input: { address: string; label: string; password: string; ticket?: string }) => {
      setBusy('trusted');
      setMsg('');
      try {
        const res = await fetch('/api/trusted', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            address: input.address.trim(),
            label: input.label.trim(),
            password: input.password,
            // Spent by the route only after the add succeeds.
            ticket: input.ticket || '',
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        track('trusted_address_added');
        // Only the account row holds the list; history and holdings did not change.
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const removeTrusted = useCallback(
    async (address: string, password: string) => {
      setBusy('remove');
      setMsg('');
      try {
        const res = await fetch('/api/trusted', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address, password }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setUnlockPin = useCallback(
    async (pin: string, password: string) => {
      setBusy('pin');
      setMsg('');
      try {
        const res = await fetch('/api/pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin, password }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setDailyLimit = useCallback(
    async (limit: number | null, password: string) => {
      setBusy('limit');
      setMsg('');
      try {
        const res = await fetch('/api/limits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ daily_send_limit_eth: limit, password }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setQuickSend = useCallback(
    async (amountEth: string | null, password: string) => {
      setBusy('quickSend');
      setMsg('');
      try {
        const res = await fetch('/api/limits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ quick_send_eth: amountEth, password }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setUsername = useCallback(
    async (username: string, password?: string) => {
      setBusy('username');
      setMsg('');
      try {
        const res = await fetch('/api/account/username', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(password ? { username, password } : { username }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setAccountLocale = useCallback(
    async (locale: LocaleCode) => {
      setBusy('locale');
      setMsg('');
      try {
        const res = await fetch('/api/account/locale', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locale }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        setLocale(normalizeLocale(json.account?.locale || locale));
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount, setLocale]
  );

  const setDefaultCallingCode = useCallback(
    async (countryIso: string) => {
      setBusy('calling-code');
      setMsg('');
      try {
        const res = await fetch('/api/account/calling-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ countryIso }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const setAttachInviteOnClaims = useCallback(
    async (enabled: boolean) => {
      setBusy('invite-attach');
      setMsg('');
      try {
        const res = await fetch('/api/account/invite-attach', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed');
        await loadAccount();
        return true;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : 'Failed');
        return false;
      } finally {
        setBusy('');
      }
    },
    [loadAccount]
  );

  const patchAppearance = useCallback((appearance: PublicAppearance) => {
    setData((current) => (current ? { ...current, appearance } : current));
  }, []);

  const explorerBase =
    holdings?.holdings?.chain?.explorerBaseUrl || 'https://sepolia-explorer.giwa.io';

  const value = useMemo(
    () => ({
      data,
      history,
      activity,
      waiting,
      historyUsdPerEth,
      holdings,
      holdingsFailed,
      error,
      signedOut,
      msg,
      setMsg,
      busy,
      setBusy,
      refreshing,
      load,
      refreshAll,
      linkCode,
      generateLink,
      addTrusted,
      removeTrusted,
      setUnlockPin,
      setDailyLimit,
      setQuickSend,
      setUsername,
      setAccountLocale,
      setDefaultCallingCode,
      setAttachInviteOnClaims,
      patchAppearance,
      explorerBase,
    }),
    [
      data,
      history,
      activity,
      waiting,
      historyUsdPerEth,
      holdings,
      holdingsFailed,
      error,
      signedOut,
      msg,
      busy,
      refreshing,
      load,
      refreshAll,
      linkCode,
      generateLink,
      addTrusted,
      removeTrusted,
      setUnlockPin,
      setDailyLimit,
      setQuickSend,
      setUsername,
      setAccountLocale,
      setDefaultCallingCode,
      setAttachInviteOnClaims,
      patchAppearance,
      explorerBase,
    ]
  );

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>;
}

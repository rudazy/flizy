/**
 * Whether one purchase may go ahead, and on which verification route.
 *
 * Every rule fails closed: a missing method row, a verification requirement
 * the provider has not stated, or a limit that cannot be read means no. The
 * verification route is always the provider's own: Flizy never treats an
 * amount, a fee or a holding period as a reason to skip verification.
 *
 * Pure: the caller reads the method rows, the limits and the account's recent
 * totals and passes them in. Explicit extensions, so node --test loads this
 * file directly.
 */

import { COUNTRY_RE, CURRENCY_RE, EXCLUDED_COUNTRIES, isDeliveryNetwork, isPaymentMethod, type PaymentMethod } from './model.ts';
import type { OnrampConfig } from './config.ts';

export type MethodRow = {
  provider: string;
  method: string;
  country: string;
  fiatCurrency: string;
  asset: string;
  network: string;
  verification: 'provider_kyc' | 'provider_simplified' | 'unknown';
  enabled: boolean;
};

export type LimitRow = {
  scope: 'country' | 'account';
  country: string | null;
  accountId: string | null;
  period: 'per_order' | 'rolling_24h' | 'rolling_30d';
  fiatCurrency: string;
  maxMinor: bigint;
  enabled: boolean;
};

export type EligibilityInput = {
  config: OnrampConfig;
  provider: string;
  accountId: string;
  /** The account's own Flizy wallet, or null when it has none yet. */
  walletAddress: string | null;
  country: string;
  fiatCurrency: string;
  fiatAmountMinor: bigint;
  paymentMethod: string;
  asset: string;
  network: string;
  methods: MethodRow[];
  limits: LimitRow[];
  /** What this account already bought in the window, same currency: every order but failed, cancelled and expired ones. */
  spentLast24hMinor: bigint;
  spentLast30dMinor: bigint;
};

export type Eligibility =
  | { eligible: true; verification: 'provider_kyc' | 'provider_simplified'; reasons: [] }
  | { eligible: false; verification: null; reasons: string[] };

const no = (reasons: string[]): Eligibility => ({ eligible: false, verification: null, reasons });

export function checkEligibility(input: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (!input.config.moduleEnabled) return no(['module_off']);
  if (!input.walletAddress) reasons.push('no_wallet');
  if (!COUNTRY_RE.test(input.country)) return no(['bad_country']);
  const excluded = EXCLUDED_COUNTRIES[input.country];
  if (excluded) return no([excluded]);
  if (!CURRENCY_RE.test(input.fiatCurrency)) return no(['bad_currency']);
  if (input.fiatAmountMinor <= 0n) return no(['bad_amount']);
  if (!isPaymentMethod(input.paymentMethod)) return no(['bad_payment_method']);
  if (!isDeliveryNetwork(input.network)) return no(['network_not_delivered']);

  const method = input.methods.find(
    (m) =>
      m.enabled &&
      m.provider === input.provider &&
      m.method === (input.paymentMethod as PaymentMethod) &&
      m.country === input.country &&
      m.fiatCurrency === input.fiatCurrency &&
      m.asset === input.asset &&
      m.network === input.network
  );
  if (!method) reasons.push('not_offered');
  else if (method.verification === 'unknown') reasons.push('verification_unknown');

  const applies = (l: LimitRow) =>
    l.enabled &&
    l.fiatCurrency === input.fiatCurrency &&
    ((l.scope === 'country' && l.country === input.country) || (l.scope === 'account' && l.accountId === input.accountId));
  for (const limit of input.limits.filter(applies)) {
    const after =
      limit.period === 'per_order'
        ? input.fiatAmountMinor
        : limit.period === 'rolling_24h'
          ? input.spentLast24hMinor + input.fiatAmountMinor
          : input.spentLast30dMinor + input.fiatAmountMinor;
    if (after > limit.maxMinor) reasons.push(`over_${limit.period}_limit`);
  }

  if (reasons.length || !method || method.verification === 'unknown') return no([...new Set(reasons)]);
  return { eligible: true, verification: method.verification, reasons: [] };
}

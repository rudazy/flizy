/**
 * Fiat on-ramp switches. Server only.
 *
 * This is deliberately not in lib/features.ts: those values are handed to the
 * browser by the root layout (components/FeaturesProvider.tsx), so a switch
 * there would put the module's name in every page. Nothing in components/,
 * the bots or the docs reads this file (test/onrampDormant.test.js).
 *
 * Two switches can be set by the environment, both off unless set to "on":
 *   FIAT_ONRAMP_MODULE   the module may run; off, every /api/onramp/* path is a
 *                        404 and the services (service.ts) refuse
 *   FIAT_ONRAMP_SANDBOX  provider sandbox calls are allowed (needs the module on)
 *
 * Everything that would take real money or show the feature to anyone is off
 * in code and no environment variable turns it on: production provider calls,
 * deposits, any screen, any chat command. Turning one on is a reviewed code
 * change, made only after provider, legal and compliance approval.
 * There are no withdrawals in this module at all: a provider delivers straight
 * to the account's own Flizy wallet, and Flizy holds nothing.
 *
 * No imports, so node --test loads this file directly.
 */

export type OnrampConfig = {
  /** The module may run; off, every /api/onramp/* path is a 404 that reads nothing. */
  moduleEnabled: boolean;
  /** Provider sandbox calls may be made (never production). */
  providerSandboxEnabled: boolean;
  /** Fixed off in this build. */
  productionProviderEnabled: false;
  /** Fixed off in this build: no screen, menu, search entry or onboarding step. */
  uiVisible: false;
  /** Fixed off in this build: no real payment is ever taken. */
  depositsEnabled: false;
  /** Fixed off in this build: no WhatsApp, Telegram or Discord command. */
  chatCommandsEnabled: false;
};

const on = (env: Record<string, string | undefined>, name: string) =>
  String(env[name] ?? '').trim().toLowerCase() === 'on';

export function onrampConfig(env: Record<string, string | undefined> = process.env): OnrampConfig {
  const moduleEnabled = on(env, 'FIAT_ONRAMP_MODULE');
  return {
    moduleEnabled,
    providerSandboxEnabled: moduleEnabled && on(env, 'FIAT_ONRAMP_SANDBOX'),
    productionProviderEnabled: false,
    uiVisible: false,
    depositsEnabled: false,
    chatCommandsEnabled: false,
  };
}

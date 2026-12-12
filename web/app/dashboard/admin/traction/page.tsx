import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { getSupabase } from '../../../../lib/supabase';
import { pageMetadata } from '../../../../lib/seo';
import { isAdminAccount } from '../../../../lib/admin.ts';
import { loadTractionInput } from '../../../../lib/tractionData.ts';
import { computeTraction } from '../../../../lib/traction.ts';
import { TractionDashboard } from '../../../../components/TractionDashboard';
import { MerchantPilotPanel } from '../../../../components/MerchantPilotPanel';
import { loadPilotInput } from '../../../../lib/merchantPilotData.ts';
import { computePilot } from '../../../../lib/merchantPilot.ts';
import { describeCallingCode } from '../../../../../lib/phoneCountries';

/**
 * Private traction dashboard for Flizy admins (accounts.is_admin, checked on
 * the server; anyone else gets a 404). Both views, without and with the test
 * and team accounts, are computed here from web/lib/traction.ts and handed to
 * the dashboard, so it switches between them without asking again. The
 * Merchant Mode pilot figures (web/lib/merchantPilot.ts) sit below, split by
 * testnet and mainnet. Counts and
 * aggregates only: no phone, email, name or address is read into the page.
 */

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata({
  title: 'Traction | Flizy',
  description: 'Private.',
  path: '/dashboard/admin/traction',
  noindex: true,
});

const DEFINITIONS: Array<[string, string]> = [
  ['Week', 'Monday 00:00 UTC to the next Monday. The current week is marked as running.'],
  ['Total users', 'Registered accounts: an email, not deleted.'],
  ['New users', 'Accounts registered during the week.'],
  ['Activated', 'Registered, email verified, and a WhatsApp or Telegram chat linked at some point; dated by the first link.'],
  ['Payment', 'A confirmed transfer from a Flizy account to another Flizy account, or an escrow claim it made. Not a swap, an NFT trade, a send to your own wallet, or an API payout. Sends to wallets no Flizy account holds are counted apart.'],
  ['Repeat payer', 'A payer this week who also paid in an earlier week.'],
  ['Repeat pair', 'A payer and recipient with two or more payments so far.'],
  ['Organic and incentivised', 'Tagged on each payment from the day tagging started: payments to the starter-pack host are incentivised. Older payments are untagged.'],
  ['Given an incentive', 'Received faucet money or won a task before the week ended.'],
  ['Qualified referral', 'An invited account that linked a chat and made three organic payments.'],
  ['Country', 'From the calling code of a verified phone only. Accounts with no verified phone are unknown.'],
  ['Without team', 'Leaves out every payment, account and platform the test and team accounts are on, either side.'],
  ['Merchant pilot', 'Merchant Mode requests, split by the chain each ran on. Activated: made a request. Paid: verified on chain. Repeat payer: a wallet that paid the same business twice or more. Payment to verified: from the Flizy wallet payment starting to the request verified as paid; outside-wallet payments are left out. Active in week N: made a request in that week counted from its first. False paid: marked paid with payments short of the amount; must stay 0. Without team leaves out the team businesses.'],
];

export default async function TractionPage() {
  const db = getSupabase();
  if (!(await isAdminAccount(db, await getAccountIdFromCookie()))) notFound();
  const [input, pilotInput] = await Promise.all([loadTractionInput(db), loadPilotInput(db)]);
  const without = computeTraction(input, { exclude: true });
  const everyone = computeTraction(input, { exclude: false });
  const countryNames = Object.fromEntries(
    [...new Set([...without.countries, ...everyone.countries].map((c) => c.dial).filter(Boolean))].map((dial) => [dial, describeCallingCode(dial)])
  );
  const pilotWithout = computePilot(pilotInput, { exclude: true });
  const pilotEveryone = computePilot(pilotInput, { exclude: false });
  return (
    <>
      <TractionDashboard without={without} everyone={everyone} countryNames={countryNames} definitions={DEFINITIONS} />
      <MerchantPilotPanel without={pilotWithout} everyone={pilotEveryone} />
    </>
  );
}

/**
 * The verified-payment notices of a merchant request (Merchant Mode slice 5),
 * sent here when the payment watcher recorded the settling payment
 * (./api/paymentWatcher.js). The site sends them when it recorded it
 * (web/lib/merchantNotice.ts, the mirror of this file; test/merchantNotice.test.js
 * holds the texts equal).
 *
 * Only after verification: the caller sends them only when api_record_payment
 * answered 'confirmed', which it does once per request. And only once: each
 * notice is first a bell row (account_notices) under a dedupe key unique per
 * account; the chat messages go only when that row is new.
 *
 * The merchant sees the customer as @username, or "a customer": never a phone,
 * email or address. The business name and the order number are the merchant's
 * own words, flattened and stripped of braces before going in a chat message.
 */

const { ethers } = require('ethers');
const { displaySafeLabel } = require('./sanitize');
const { walletKey } = require('./walletKey');

const DECIMALS = Object.freeze({ ETH: 18, FLZ: 18, TUSD: 6 });
const LABELS = Object.freeze({ ETH: 'ETH', FLZ: 'FLZ', TUSD: 'tUSD' });

/** Words from a merchant, safe in a chat message: one line, no control characters, no braces. */
function safe(raw, max) {
  return displaySafeLabel(String(raw == null ? '' : raw).replace(/[{}]/g, ''), max);
}

/**
 * @param {{ units: string, asset: string, reference: string|null, businessName: string|null, payerUsername: string|null, link: string, network: string }} p
 * @returns {{ merchant: string, payer: string }}
 */
function merchantPaidTexts(p) {
  const decimals = DECIMALS[p.asset] ?? 18;
  const amount = ethers.formatUnits(BigInt(p.units), decimals).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  const unit = LABELS[p.asset] ?? p.asset;
  const ref = p.reference ? safe(p.reference, 40) : '';
  const forRef = ref ? ` for ${ref}` : '';
  const who = p.payerUsername && /^[a-z][a-z0-9]{2,23}$/.test(p.payerUsername) ? `@${p.payerUsername}` : 'a customer';
  const business = safe(p.businessName, 50) || 'the business';
  const tail = `Verified on ${p.network}. Details: ${p.link}\nTestnet: no real value.`;
  return {
    merchant: `Payment received: ${amount} ${unit}${forRef} from ${who}. ${tail}`,
    payer: `Paid: ${amount} ${unit} to ${business}${forRef}. ${tail}`,
  };
}

/**
 * Send the notices of a merchant request that has just settled. Never throws.
 * @param {{ supabase: object, notify: (accountId: string, body: string) => Promise<unknown>, siteUrl: string, network: string, log?: object }} deps
 * @param {string} transactionId
 * @param {string|null} payerAddress
 */
async function sendMerchantPaidNotices(deps, transactionId, payerAddress) {
  const { supabase, notify, siteUrl, network, log = console } = deps;
  try {
    const { data: tx } = await supabase
      .from('api_transactions')
      .select('id, source, amount, received_units, asset, reference, public_token, platform_id')
      .eq('id', transactionId)
      .maybeSingle();
    if (!tx || tx.source !== 'merchant' || !tx.public_token) return;
    const { data: platform } = await supabase.from('api_platforms').select('account_id').eq('id', tx.platform_id).maybeSingle();
    const merchantId = platform && platform.account_id;
    if (!merchantId) return;
    const { data: merchant } = await supabase.from('accounts').select('business_name').eq('id', merchantId).maybeSingle();
    let payer = null;
    const payerWallet = walletKey(payerAddress);
    if (payerWallet) {
      const { data } = await supabase.from('accounts').select('id, username').eq('agent_wallet_lc', payerWallet).limit(1);
      const found = (data || [])[0];
      if (found && found.id !== merchantId) payer = found;
    }
    const texts = merchantPaidTexts({
      units: String(tx.received_units ?? tx.amount),
      asset: tx.asset,
      reference: tx.reference,
      businessName: (merchant && merchant.business_name) || null,
      payerUsername: (payer && payer.username) || null,
      link: `${String(siteUrl || '').replace(/\/$/, '')}/pay/o/${tx.public_token}`,
      network,
    });
    await notifyOnce(supabase, notify, merchantId, `merchant-paid:${transactionId}`, texts.merchant);
    if (payer) await notifyOnce(supabase, notify, payer.id, `merchant-paid-payer:${transactionId}`, texts.payer);
  } catch (err) {
    log.warn(`[merchant notice] ${transactionId}: ${err && err.message ? err.message : 'failed'}`);
  }
}

/** The bell row first; the chat message only when it is new. */
async function notifyOnce(supabase, notify, accountId, dedupeKey, body) {
  const { data, error } = await supabase
    .from('account_notices')
    .insert({ account_id: accountId, kind: 'payment', body: body.slice(0, 600), dedupe_key: dedupeKey })
    .select('id');
  // A unique violation means it was already sent: nothing more to do.
  if (error || !data || data.length === 0) return;
  await notify(accountId, body);
}

module.exports = { merchantPaidTexts, sendMerchantPaidNotices };

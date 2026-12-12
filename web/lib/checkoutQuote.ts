import { ethers } from 'ethers';
import { CHECKOUT_QUOTE_SIGNER, CHECKOUT_RECEIVER, type SignedCheckoutQuote } from './checkoutReceiver.ts';
import { PAYMENT_RECEIVER_CHAIN } from './paymentReceiver.ts';
import { activeFeeConfig, quoteMerchantFee } from './feeQuote.ts';
import { payAssetForToken, type ExternalPayment } from './externalPay.ts';

/**
 * Quotes for FlizyCheckoutReceiver, signed on the server only, and the reading
 * of what it paid. Mirrored for chat and the VPS watcher by
 * lib/api/checkoutQuote.js; test/checkoutReceiver.test.js holds the two to the
 * same digest, signature and fee.
 *
 * The fee is the merchant fee (FEE_MERCHANT_BPS of the amount, at least
 * FEE_MERCHANT_MIN_USD), out of what the platform receives, and never more
 * than the contract allows, a tenth of the amount. With Flizy fees off it is
 * 0: the quote is still signed, since the contract takes no payment without
 * one.
 *
 * CHECKOUT_QUOTE_SIGNER_KEY is the key the contract trusts (its address is
 * CHECKOUT_QUOTE_SIGNER, fixed at deploy). Server only, never NEXT_PUBLIC_.
 * Unset, new checkouts are paid through FlizyPaymentReceiver as before, with
 * no fee; set to any other key, every quote and every new checkout fails
 * loudly rather than signing something the contract would refuse.
 */

/** How long a quote can be paid: long enough to approve a token and pay. */
export const QUOTE_TTL_SECONDS = 15 * 60;

/** A fee is at most amount / this: the contract's MAX_FEE_DIVISOR. */
export const MAX_FEE_DIVISOR = 10n;

export const QUOTE_DOMAIN = {
  name: 'FlizyCheckoutReceiver',
  version: '1',
  chainId: PAYMENT_RECEIVER_CHAIN.id,
  verifyingContract: CHECKOUT_RECEIVER,
} as const;

export const QUOTE_TYPES = {
  Quote: [
    { name: 'invoiceId', type: 'bytes32' },
    { name: 'payee', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'fee', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

const EVENT_IFACE = new ethers.Interface([
  'event CheckoutPaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee)',
]);
export const CHECKOUT_PAID_TOPIC = EVENT_IFACE.getEvent('CheckoutPaid')!.topicHash;

type Env = Record<string, string | undefined>;

/** The quote signing key, or null when it is not set. Throws when it is set to a key the contract does not trust. */
export function quoteSigner(env: Env = process.env): ethers.Wallet | null {
  const raw = String(env.CHECKOUT_QUOTE_SIGNER_KEY || '').trim();
  if (!raw) return null;
  let wallet: ethers.Wallet;
  try {
    wallet = new ethers.Wallet(raw);
  } catch {
    throw new Error('CHECKOUT_QUOTE_SIGNER_KEY is not a private key');
  }
  if (wallet.address !== ethers.getAddress(CHECKOUT_QUOTE_SIGNER)) {
    throw new Error('CHECKOUT_QUOTE_SIGNER_KEY is not the key FlizyCheckoutReceiver trusts');
  }
  return wallet;
}

/**
 * The receiver a new checkout is created for, lowercase: FlizyCheckoutReceiver
 * once quotes can be signed, otherwise null (FlizyPaymentReceiver, no fee).
 * Throws on a wrong key, like quoteSigner.
 */
export function receiverForNewCheckout(env: Env = process.env): string | null {
  return quoteSigner(env) ? CHECKOUT_RECEIVER.toLowerCase() : null;
}

/** The fee capped at what the contract accepts. */
export function capFee(feeUnits: bigint, amountUnits: bigint): bigint {
  const most = amountUnits / MAX_FEE_DIVISOR;
  return feeUnits > most ? most : feeUnits;
}

/** A fixed rate (basis points) of amountUnits, rounded up, capped. 0 bps is no fee. */
export function fixedFeeUnits(amountUnits: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps < 0 || bps > 1000) throw new Error('fixed fee rate out of range');
  if (bps === 0 || amountUnits <= 0n) return 0n;
  return capFee((amountUnits * BigInt(bps) + 9999n) / 10000n, amountUnits);
}

/**
 * The fee on a checkout payment of amountUnits: the merchant fee, capped; 0 with
 * fees off. A merchant request (web/lib/merchantRequests.ts) passes fixedBps,
 * the rate fixed when it was made: that rate of what is paid, rounded up,
 * capped, whatever the fee settings say now. Throws when it cannot be priced.
 */
export async function checkoutFeeUnits(p: {
  provider: ethers.Provider;
  asset: string;
  amountUnits: bigint;
  flzPool: { flz: string; pair: string };
  env?: Env;
  fixedBps?: number | null;
}): Promise<bigint> {
  if (p.fixedBps != null) return fixedFeeUnits(p.amountUnits, p.fixedBps);
  const cfg = activeFeeConfig(p.env ?? process.env);
  if (!cfg) return 0n;
  const quote = await quoteMerchantFee({ provider: p.provider, asset: p.asset, amountUnits: p.amountUnits, cfg, flzPool: p.flzPool });
  return quote ? capFee(BigInt(quote.feeUnits), p.amountUnits) : 0n;
}

/** Sign a quote for paying `amount` (fee included) to this checkout. */
export async function signCheckoutQuote(p: {
  signer: ethers.Wallet;
  invoiceId: string;
  payee: string;
  token: string | null;
  amount: bigint;
  fee: bigint;
  now?: number;
}): Promise<SignedCheckoutQuote> {
  if (p.amount <= 0n) throw new Error('quote amount must be positive');
  if (p.fee < 0n || p.fee > p.amount / MAX_FEE_DIVISOR) throw new Error('quote fee is over the cap');
  const value = {
    invoiceId: ethers.hexlify(ethers.getBytes(p.invoiceId)),
    payee: ethers.getAddress(p.payee),
    token: p.token ? ethers.getAddress(p.token) : ethers.ZeroAddress,
    amount: p.amount,
    fee: p.fee,
    deadline: BigInt(Math.floor((p.now ?? Date.now()) / 1000) + QUOTE_TTL_SECONDS),
  };
  if (ethers.getBytes(value.invoiceId).length !== 32) throw new Error('invoice id must be 32 bytes');
  const signature = await p.signer.signTypedData(QUOTE_DOMAIN, QUOTE_TYPES, value);
  return {
    receiver: CHECKOUT_RECEIVER as `0x${string}`,
    quote: {
      invoiceId: value.invoiceId as `0x${string}`,
      payee: value.payee as `0x${string}`,
      token: value.token as `0x${string}`,
      amount: value.amount.toString(),
      fee: value.fee.toString(),
      deadline: value.deadline.toString(),
    },
    signature: signature as `0x${string}`,
  };
}

/** The tuple the contract takes, from a signed quote. */
export function quoteArgs(q: SignedCheckoutQuote['quote']) {
  return [q.invoiceId, q.payee, q.token, BigInt(q.amount), BigInt(q.fee), BigInt(q.deadline)] as const;
}

export type CheckoutPayment = ExternalPayment & { feeUnits: bigint };

type ReceiptLike = {
  status: number | null;
  logs: ReadonlyArray<{ address: string; topics: ReadonlyArray<string>; data: string; index: number }>;
};

/**
 * The CheckoutPaid events in a receipt that pay this checkout: from
 * FlizyCheckoutReceiver only, with its invoice id, to its platform's wallet,
 * in its asset. Pure, so the rules are testable without a chain. A failed
 * transaction paid nothing.
 */
export function checkoutPaidIn(receipt: ReceiptLike, view: { payee: string; invoiceId: string; asset: string }): CheckoutPayment[] {
  if (receipt.status !== 1) return [];
  const payee = view.payee.toLowerCase();
  const invoice = view.invoiceId.toLowerCase();
  const found: CheckoutPayment[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== CHECKOUT_RECEIVER.toLowerCase() || log.topics[0] !== CHECKOUT_PAID_TOPIC) continue;
    let parsed: ethers.LogDescription | null;
    try {
      parsed = EVENT_IFACE.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (!parsed) continue;
    const [invoiceId, payer, to, token, units, fee] = parsed.args as unknown as [string, string, string, string, bigint, bigint];
    if (invoiceId.toLowerCase() !== invoice || to.toLowerCase() !== payee || units <= 0n || fee > units) continue;
    const listed = payAssetForToken(token);
    if (!listed || listed.asset !== view.asset) continue;
    found.push({
      logIndex: log.index,
      invoiceId: invoice,
      payer: payer.toLowerCase(),
      payee,
      token: token.toLowerCase(),
      asset: listed.asset,
      units,
      amount: ethers.formatUnits(units, listed.decimals),
      feeUnits: fee,
    });
  }
  return found;
}

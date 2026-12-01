/**
 * FlizyCheckoutReceiver on GIWA Sepolia (deployments/giwa-sepolia.json,
 * "checkoutReceiver"): Flizy Pay API checkouts, with Flizy's fee. Each payment
 * carries a quote Flizy signed (web/lib/checkoutQuote.ts); the platform gets
 * the amount less the fee and the treasury gets the fee, in one transaction.
 * Pay page payments stay on FlizyPaymentReceiver (./paymentReceiver.ts), which
 * carries no fee. test/checkoutReceiver.test.js keeps these equal to the
 * deployment record.
 *
 * Constants only, so the checkout page can import this without pulling in a
 * chain library.
 */
export const CHECKOUT_RECEIVER = '0x52a72cB86Ed5aeC81aF90A6ED79eBBd3BdE52ee3';

/** The address whose key signs quotes. Fixed in the contract at deploy. */
export const CHECKOUT_QUOTE_SIGNER = '0x81Fb7Ed21B9843D2D5C232A7F3e959F91993401B';

/** A quote as the API hands it to the page: numbers as decimal strings. */
export type CheckoutQuote = {
  invoiceId: `0x${string}`;
  payee: `0x${string}`;
  token: `0x${string}`;
  amount: string;
  fee: string;
  deadline: string;
};

export type SignedCheckoutQuote = { receiver: `0x${string}`; quote: CheckoutQuote; signature: `0x${string}` };

const QUOTE_TUPLE = {
  name: 'q',
  type: 'tuple',
  components: [
    { name: 'invoiceId', type: 'bytes32' },
    { name: 'payee', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'fee', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

/** The two calls a payer makes. */
export const CHECKOUT_RECEIVER_ABI = [
  {
    type: 'function',
    name: 'payNative',
    stateMutability: 'payable',
    inputs: [QUOTE_TUPLE, { name: 'signature', type: 'bytes' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'payToken',
    stateMutability: 'nonpayable',
    inputs: [QUOTE_TUPLE, { name: 'signature', type: 'bytes' }],
    outputs: [],
  },
] as const;

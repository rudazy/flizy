/**
 * The Wallet page's big number: everything the wallet holds, valued in ETH.
 *
 * ETH counts as itself. Each token counts at its GIWA pool price in ETH, the
 * same prices Explore lists (GET /api/tokens): FLZ by name, every other listed
 * token by its contract address. A token with no pool price is left out,
 * never guessed, so the total can be less than the wallet is worth but never
 * more. Savings are ETH only and are not in it, as they are not in the ETH
 * balance the page shows.
 */

export type PricedHolding = { symbol: string; address: string | null; verified?: boolean; balance: string | number | null };

/** Pool prices from GET /api/tokens rows: by lowercase address, and FLZ by name when a row has no address. */
export function priceTable(rows: Array<{ symbol?: string; address?: string | null; priceEth?: string | number | null }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const price = Number(row.priceEth);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (row.address) out.set(row.address.toLowerCase(), price);
    else if (row.symbol === 'FLZ') out.set('FLZ', price);
  }
  return out;
}

/** The price of one held token, or undefined when it has none. */
export function priceOf(token: PricedHolding, prices: Map<string, number>): number | undefined {
  const byAddress = token.address ? prices.get(token.address.toLowerCase()) : undefined;
  const isFlz = Boolean(token.verified) && token.symbol.toUpperCase() === 'FLZ';
  return isFlz ? (prices.get('FLZ') ?? byAddress) : byAddress;
}

/** ETH held plus every priced token at its price. Null when the ETH figure is not known. */
export function walletTotalEth(ethHeld: number | null, tokens: PricedHolding[], prices: Map<string, number>): number | null {
  if (ethHeld == null || !Number.isFinite(ethHeld)) return null;
  let total = ethHeld;
  for (const token of tokens) {
    const price = priceOf(token, prices);
    const held = Number(token.balance);
    if (price && Number.isFinite(held) && held > 0) total += held * price;
  }
  return total;
}

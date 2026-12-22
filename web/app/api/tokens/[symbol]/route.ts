import { NextResponse } from 'next/server';
import { getAccountIdFromCookie } from '../../../../lib/cookies';
import { ClientError, apiErrorBodyAllowingClientError } from '../../../../lib/apiError';
import { isChartInterval, isChartRange, type ChartInterval } from '../../../../lib/tokenMarket';
import { snapshotFor } from '../../../../lib/tokenMarketServer';
import { cachedFlzDay, cachedTokenDay } from '../../../../lib/flzMarketCache';
import { ethUsd } from '../../../../lib/ethUsd';
import { describeHeldToken, describeListedToken } from '../../../../lib/accountTokens';
import { anonymousReadLimit } from '../../../../lib/readLimit';

const ROUTE = 'GET /api/tokens/[symbol]';

/** The candle size asked for (?interval=), or null for the range's own candles. */
function intervalOf(req: Request): ChartInterval | null {
  const raw = new URL(req.url).searchParams.get('interval') || '';
  return isChartInterval(raw) ? raw : null;
}


/**
 * FLZ is the verified market. A contract address is a listed or wallet token,
 * read from its own pool. Without a Flizy session (wallet mode) only FLZ and
 * listed tokens open; a token only a Flizy wallet holds needs the account.
 */
export async function GET(req: Request, { params: paramsIn }: { params: Promise<{ symbol: string }> }) {
  const params = await paramsIn;
  try {
    const accountId = await getAccountIdFromCookie();
    const limited = await anonymousReadLimit(accountId);
    if (limited) return limited;

    const raw = String(params.symbol || '').trim();
    if (/^0x[0-9a-fA-F]{40}$/.test(raw)) {
      const described = accountId ? await describeHeldToken(accountId, raw) : describeListedToken(raw);
      if ('listedSymbol' in described) {
        return NextResponse.json({ listedSymbol: described.listedSymbol });
      }
      if ('missing' in described) {
        return NextResponse.json({ error: described.missing }, { status: 404 });
      }
      // The same market the FLZ page shows, read from this token's ETH pool.
      // A token with no pool, or a pool that cannot be read, still opens: the
      // page shows the warning and no figures, and trading stays off.
      const held = described.held;
      const requested = new URL(req.url).searchParams.get('range') || '1h';
      const range = isChartRange(requested) ? requested : '1h';
      const [day, usdPerEth] = await Promise.all([
        cachedTokenDay(held.address, held.symbol, held.decimals).catch(() => null),
        ethUsd(),
      ]);
      return NextResponse.json({ held, market: day ? snapshotFor(day, range, intervalOf(req)) : null, usdPerEth });
    }

    const symbol = raw.toLowerCase();
    if (symbol !== 'flz') {
      return NextResponse.json({ error: 'This token is not listed.' }, { status: 404 });
    }

    const requested = new URL(req.url).searchParams.get('range') || '1h';
    const range = isChartRange(requested) ? requested : '1h';
    const [day, usdPerEth] = await Promise.all([cachedFlzDay(), ethUsd()]);
    // usdPerEth is for the ≈ dollar figures only; null when the price source is down.
    return NextResponse.json({ market: snapshotFor(day, range, intervalOf(req)), usdPerEth });
  } catch (err) {
    const status = err instanceof ClientError ? 400 : 500;
    return NextResponse.json(apiErrorBodyAllowingClientError(ROUTE, err), { status });
  }
}

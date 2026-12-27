/**
 * The site stays light, and Explore shows its tokens at once.
 *
 * Privy (with WalletConnect, Coinbase and Solana code) was about 2.3 MB of
 * JavaScript on every dashboard, login, signup, pay and checkout page. It now
 * loads only when an outside wallet is in play. Explore waited on five cold
 * chain reads before showing a single token.
 *
 * What is pinned: only components/PrivyWalletBridge.tsx imports Privy, and
 * only through a dynamic import, so no page bundles it up front; the provider
 * loads it when this browser connected before, early on pay and checkout
 * pages, and otherwise on connect; Explore shows the listed tokens before any
 * figure arrives and keeps the last list for the next visit, without the
 * account's stars; the pool read does not ask the node for its chain id on
 * every request, sends independent requests together, and the Explore rows
 * skip the trade receipts they never show.
 *
 * Run: node --test test/pageWeight.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function files(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) files(rel, out);
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(rel);
  }
  return out;
}

describe('Privy loads only when it is needed', () => {
  it('only the bridge imports Privy (CustodyDoor is imported by nothing)', () => {
    const importers = [...files('web/app'), ...files('web/components'), ...files('web/lib')].filter((f) =>
      /from '@privy-io\//.test(read(f))
    );
    assert.deepEqual(importers.sort(), ['web/components/CustodyDoor.tsx', 'web/components/PrivyWalletBridge.tsx']);
    const users = [...files('web/app'), ...files('web/components')].filter(
      (f) => f !== 'web/components/CustodyDoor.tsx' && /CustodyDoor['"]/.test(read(f))
    );
    assert.deepEqual(users, [], 'CustodyDoor would pull Privy into a page');
  });

  it('the bridge is reached through a dynamic import only', () => {
    const IMPORTS_BRIDGE = /import\(['"]\.\/PrivyWalletBridge['"]\)|from ['"][^'"]*PrivyWalletBridge['"]/;
    const importers = [...files('web/app'), ...files('web/components')].filter((f) => IMPORTS_BRIDGE.test(read(f)));
    assert.deepEqual(importers, ['web/components/ExternalWalletProvider.tsx']);
    const provider = read('web/components/ExternalWalletProvider.tsx');
    assert.match(provider, /const PrivyWalletBridge = dynamic\(\(\) => import\('\.\/PrivyWalletBridge'\), \{ ssr: false \}\);/);
    assert.doesNotMatch(provider, /^import .*PrivyWalletBridge/m);
  });

  it('loads at once for a browser that connected before, early where paying is the point, and otherwise on connect', () => {
    const provider = read('web/components/ExternalWalletProvider.tsx');
    assert.match(provider, /if \(!wasTurnedOff\(\) && privyConnectedBefore\(\)\) \{\n\s+setLoad\(true\);\n\s+\} else if \(eager\) \{/);
    assert.match(provider, /const connect = useCallback\(async \(\) => \{\n\s+setLoad\(true\);/);
    assert.match(provider, /\{load \? <PrivyWalletBridge appId=\{appId\} onState=\{onState\} api=\{api\} \/> : null\}/);
    // Beside the page, not around it: children come first, the bridge after.
    assert.match(provider, /<WalletContext\.Provider value=\{value\}>\n\s+\{children\}\n\s+\{load \?/);
    assert.match(read('web/components/externalWalletShared.ts'), /window\.localStorage\.getItem\('privy:connections'\)/);
    for (const page of ['web/app/checkout/[id]/page.tsx', 'web/app/pay/[code]/page.tsx', 'web/app/pay/c/[code]/page.tsx']) {
      assert.match(read(page), /<ExternalWalletProvider eager>/, page);
    }
    for (const page of ['web/app/dashboard/layout.tsx', 'web/app/login/page.tsx', 'web/app/signup/page.tsx']) {
      assert.match(read(page), /<ExternalWalletProvider>/, page);
    }
  });

  it('the bridge reports plain state only, so a Privy render can never loop the page', () => {
    // Privy returns new functions on every render. Reporting them as state
    // looped the page into React error 185 (found by the dev browser walk).
    const bridge = read('web/components/PrivyWalletBridge.tsx');
    assert.match(bridge, /useEffect\(\(\) => onState\(\{ address, ready \}\), \[address, ready, onState\]\);/);
    assert.match(bridge, /api\.current = \{ connect, disconnect, provider \};/);
    assert.doesNotMatch(bridge, /onState\(\{[^}]*connect/);
    const provider = read('web/components/ExternalWalletProvider.tsx');
    assert.match(provider, /const \[bridged, setBridged\] = useState<BridgeState \| null>\(null\);/);
  });

  it('a signed-out wallet visitor still waits for a reconnect instead of seeing the login', () => {
    const provider = read('web/components/ExternalWalletProvider.tsx');
    assert.match(provider, /ready: bridged \? bridged\.ready : checked && !load,/);
    assert.match(read('web/components/DashboardGate.tsx'), /signedOut && !data && wallet && !wallet\.ready && isWalletModePath\(pathname\)/);
  });
});

describe('Explore shows its tokens at once', () => {
  const src = read('web/components/ExploreTokens.tsx');

  it('the listed tokens are on screen before any figure arrives', () => {
    assert.match(src, /\{ symbol: 'FLZ', name: 'Flizy', verified: true \},\n\s+\.\.\.LISTED_TOKENS\.map/);
    assert.match(src, /\{tokens === null && !error \? \(\n\s+<div className="grid grid-cols-\[minmax\(0,1fr\)\] gap-\[5px\]" aria-busy="true">\n\s+\{KNOWN_TOKENS\.map/);
    assert.doesNotMatch(src, /t\('common\.loading'\)/, 'no Loading line on the token list');
  });

  it('a return visit shows the last list at once, and the stars are not kept', () => {
    assert.match(src, /const cached = readListCache\(\);\n\s+if \(cached\) setTokens\(\(current\) => current \?\? cached\);/);
    assert.match(src, /writeListCache\(fresh\);/);
    assert.match(src, /tokens\.map\(\(\{ watched: _watched, \.\.\.rest \}\) => rest\)/);
    // Storage that throws never breaks the page.
    assert.match(src, /function readListCache\(\): DiscoveryToken\[\] \| null \{\n\s+try \{/);
    assert.match(src, /function writeListCache\(tokens: DiscoveryToken\[\]\) \{\n\s+try \{/);
  });
});

describe('the pool read is quick', () => {
  const server = read('web/lib/tokenMarketServer.ts');

  it('trusts the configured chain instead of asking the node for it again and again', () => {
    assert.match(server, /new ethers\.JsonRpcProvider\(chain\.rpcUrl, chain\.chainId, \{ staticNetwork: true \}\)/);
    assert.doesNotMatch(server, /new ethers\.JsonRpcProvider\(chain\.rpcUrl, chain\.chainId\)/);
  });

  it('sends independent requests together', () => {
    assert.match(server, /const headRead = provider\.getBlock\('latest'\);/);
    assert.match(server, /const \[start, \{ logs, missed \}\] = await Promise\.all\(\[provider\.getBlock\(fromNumber\), swapLogs\(/);
    assert.match(server, /const CHUNK_PARALLEL = 12;/);
    assert.match(server, /inBatches\(latest, ACTIVITY_ROWS,/);
  });

  it('the Explore rows skip the trade receipts; the token page keeps them', () => {
    assert.match(read('web/lib/flzMarketCache.ts'), /decimals: listed\.decimals \}, \{ activity: false \}\);/);
    assert.match(server, /const latest = opts\.activity === false \? \[\] : withPrints\.slice\(-ACTIVITY_ROWS\)\.reverse\(\);/);
    assert.match(read('web/lib/flzMarketCache.ts'), /export const cachedFlzDay = unstable_cache\(\(\) => loadFlzDay\(\)/);
  });

  it('the read-only routes use the static network too', () => {
    for (const f of [
      'web/lib/accountTokens.ts',
      'web/lib/tokenHoldersServer.ts',
      'web/app/api/holdings/route.ts',
      'web/app/api/nfts/route.ts',
      'web/app/api/ammora/tokens/route.ts',
      'web/app/api/swap/quote/route.ts',
      'web/app/api/pay/fee/route.ts',
    ]) {
      const s = read(f);
      assert.match(s, /new ethers\.JsonRpcProvider\([^,()]+, [^,()]+, \{ staticNetwork: true \}\)/, f);
      // No provider built from a url and chain id alone.
      assert.doesNotMatch(s, /new ethers\.JsonRpcProvider\([^,()]+,\s*[^,(){}]+\)/, f);
    }
  });
});

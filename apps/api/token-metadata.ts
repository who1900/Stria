import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { config } from './config.js';
import { canonicalSymbol, missingSymbol } from '../../packages/core/token-symbol.js';
import { provider } from './gecko.js';
import { trustedImage } from './token-image.js';
import type { Asset, NormalizedTransaction } from '../../packages/core/types.js';

// Exact mainnet mint records from solana-labs/token-list, excluding conflicting entries.
const legacy: Record<string, [string, string]> = JSON.parse(
  gunzipSync(readFileSync(new URL('./mainnet-token-list.json.gz', import.meta.url))).toString(
    'utf8',
  ),
);
type Metadata = { symbol: string; name?: string; source: string; gecko?: Asset['gecko'] };
const cache = new Map<string, { value?: Metadata; expires: number }>();
const pending = new Map<string, Promise<void>>();
const clean = (value: unknown, max: number) => {
  if (typeof value !== 'string') return;
  const s = value.replace(/\0+$/g, '').trim();
  if (s && !/^\[invalid\]$/i.test(s) && s.length <= max && !/[\p{Cc}\p{Cf}<>]/u.test(s)) return s;
};
async function json(url: string, init: RequestInit = {}) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    return r.ok ? await r.json() : undefined;
  } catch {
    return undefined;
  }
}
// Some listed assets no longer have an indexed pool. Reuse one chain-wide
// directory across investigations and ignore ambiguous duplicate records.
let directory: Promise<Map<string, Metadata>> | undefined;
let directoryExpires = 0;
function solanaDirectory() {
  if (directory && Date.now() < directoryExpires) return directory;
  directoryExpires = Date.now() + 3600000;
  directory = json('https://tokens.coingecko.com/solana/all.json', { redirect: 'error' }).then(
    (r) => {
      const result = new Map<string, Metadata>(),
        seen = new Set<string>();
      if (!Array.isArray(r?.tokens)) {
        directoryExpires = Date.now() + 300000;
        return result;
      }
      for (const row of r.tokens) {
        const mint = row?.address,
          symbol = clean(row?.symbol, 96);
        if (typeof mint !== 'string' || !symbol) continue;
        if (seen.has(mint)) {
          result.delete(mint);
          continue;
        }
        seen.add(mint);
        const name = clean(row.name, 256);
        result.set(mint, {
          symbol,
          name,
          source: 'CoinGecko',
          gecko: { source: 'CoinGecko', symbol, name, image: trustedImage(row.logoURI) },
        });
      }
      return result;
    },
  );
  return directory;
}
async function load(ids: string[]) {
  const found = new Map<string, Metadata>(),
    requested = new Set(ids);
  function add(id: unknown, symbol: unknown, name: unknown, source: string) {
    if (typeof id !== 'string' || !requested.has(id) || found.has(id)) return;
    const ticker = clean(symbol, 96);
    if (ticker) found.set(id, { symbol: ticker, name: clean(name, 256), source });
  }
  const { base, headers, source } = provider();
  // Match the requested chain and exact case-sensitive mint, including unlisted DEX tokens.
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 30) batches.push(ids.slice(i, i + 30));
  await Promise.all(
    Array.from({ length: Math.min(3, batches.length) }, async () => {
      while (batches.length) {
        const batch = batches.shift()!;
        const r = await json(base + '/networks/solana/tokens/multi/' + batch.join(','), {
          headers,
          redirect: 'error',
        });
        if (!Array.isArray(r?.data)) continue;
        for (const row of r.data) {
          const a = row?.attributes;
          if (
            !batch.includes(a?.address) ||
            row.id !== 'solana_' + a.address ||
            row.type !== 'token'
          )
            continue;
          const symbol = clean(a.symbol, 96);
          if (!symbol) continue;
          const name = clean(a.name, 256),
            id = clean(a.coingecko_coin_id, 128);
          const coinId = id && /^[a-z0-9_-]+$/i.test(id) ? id : undefined;
          found.set(a.address, {
            symbol,
            name,
            source,
            gecko: { source, symbol, name, coinId, image: trustedImage(a.image_url) },
          });
        }
      }
    }),
  );
  const incomplete = ids.filter((id) => !found.get(id)?.gecko?.image);
  if (incomplete.length) {
    const list = await solanaDirectory();
    for (const id of incomplete) {
      const fallback = list.get(id),
        primary = found.get(id);
      if (!fallback) continue;
      if (!primary) found.set(id, fallback);
      else if (primary.gecko) primary.gecko.image = fallback.gecko?.image;
    }
  }
  const remaining = () => ids.filter((id) => !found.has(id) && !canonicalSymbol(id));
  if (config.solscan && remaining().length) {
    const url = new URL('https://pro-api.solscan.io/v2.0/token/meta/multi');
    remaining().forEach((id) => url.searchParams.append('address[]', id));
    const r = await json(url.href, { headers: { token: config.solscan } });
    if (r?.success && Array.isArray(r.data))
      for (const a of r.data) add(a?.address, a?.symbol, a?.name, 'Solscan');
  }
  if (config.helius && remaining().length) {
    const r = await json(
      'https://mainnet.helius-rpc.com/?api-key=' + encodeURIComponent(config.helius),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAssetBatch',
          params: { ids: remaining() },
        }),
      },
    );
    if (Array.isArray(r?.result))
      for (const a of r.result)
        add(
          a?.id,
          clean(a?.content?.metadata?.symbol, 96) ?? a?.token_info?.symbol,
          a?.content?.metadata?.name,
          'Helius DAS',
        );
  }
  for (const id of remaining()) {
    const record = legacy[id];
    if (record) add(id, record[0], record[1], 'Solana Token List');
  }
  const unknown = remaining();
  for (let i = 0; i < unknown.length; i += 30) {
    const r = await json(
      'https://api.dexscreener.com/tokens/v1/solana/' + unknown.slice(i, i + 30).join(','),
    );
    if (Array.isArray(r))
      for (const pair of r) {
        if (pair?.chainId !== 'solana') continue;
        for (const token of [pair.baseToken, pair.quoteToken])
          add(token?.address, token?.symbol, token?.name, 'DEX Screener');
      }
  }
  for (const id of ids) {
    cache.delete(id);
    cache.set(id, {
      value: found.get(id),
      expires: Date.now() + (found.has(id) ? 3600000 : 300000),
    });
  }
  while (cache.size > 50000) cache.delete(cache.keys().next().value!);
}
export async function resolveTokenSymbols(
  txs: NormalizedTransaction[],
  mode: 'refresh' | 'saved' = 'refresh',
) {
  const assets = txs.flatMap((t) => [
    ...t.events.map((e) => e.asset),
    ...t.balances.map((b) => b.asset),
  ]);
  // The journal retains source-backed metadata for each observation. Reopening an
  // existing revision also upgrades older records that lack a Gecko identity.
  const candidates = mode === 'saved' ? assets.filter((a) => !a.gecko || !a.symbol) : assets;
  const ids = [...new Set(candidates.map((a) => a.mint))].filter((id) =>
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id),
  );
  const batchSize = config.solscan ? 50 : 500;
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize),
      missing = batch.filter(
        (id) => !pending.has(id) && (cache.get(id)?.expires ?? 0) <= Date.now(),
      );
    if (missing.length) {
      const task = load(missing).finally(() => {
        for (const id of missing) pending.delete(id);
      });
      for (const id of missing) pending.set(id, task);
    }
    await Promise.all(new Set(batch.map((id) => pending.get(id))));
  }
  for (const a of assets) {
    if (a.mint === 'SOL') continue;
    const meta = cache.get(a.mint)?.value;
    if (a.gecko && !meta?.gecko) continue;
    a.symbol =
      canonicalSymbol(a.mint) ??
      meta?.symbol ??
      (a.symbolSource ? a.symbol : missingSymbol(a.mint));
    if (meta) {
      if (meta.gecko) a.gecko = meta.gecko;
      a.symbolSource = canonicalSymbol(a.mint) ? 'Stria · canonical mint' : meta.source;
      if (meta.name) a.name = meta.name;
    }
  }
}

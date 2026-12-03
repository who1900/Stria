import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { config } from './config.js';
import { canonicalSymbol, missingSymbol } from '../../packages/core/token-symbol.js';
import type { NormalizedTransaction } from '../../packages/core/types.js';

// Exact mainnet mint records from solana-labs/token-list, excluding conflicting entries.
const legacy: Record<string, [string, string]> = JSON.parse(
  gunzipSync(readFileSync(new URL('./mainnet-token-list.json.gz', import.meta.url))).toString(
    'utf8',
  ),
);
type Metadata = { symbol: string; name?: string; source: string };
const cache = new Map<string, { value?: Metadata; expires: number }>();
const pending = new Map<string, Promise<void>>();
const clean = (value: unknown, max: number) => {
  if (typeof value !== 'string') return;
  const s = value.replace(/\0+$/g, '').trim();
  if (s && s.length <= max && !/[\p{Cc}\p{Cf}<>]/u.test(s)) return s;
};
async function json(url: string, init: RequestInit = {}) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    return r.ok ? await r.json() : undefined;
  } catch {
    return undefined;
  }
}
async function load(ids: string[]) {
  const found = new Map<string, Metadata>(),
    requested = new Set(ids);
  function add(id: unknown, symbol: unknown, name: unknown, source: string) {
    if (typeof id !== 'string' || !requested.has(id) || found.has(id)) return;
    const ticker = clean(symbol, 96);
    if (ticker) found.set(id, { symbol: ticker, name: clean(name, 256), source });
  }
  if (config.solscan) {
    const url = new URL('https://pro-api.solscan.io/v2.0/token/meta/multi');
    ids.forEach((id) => url.searchParams.append('address[]', id));
    const r = await json(url.href, { headers: { token: config.solscan } });
    if (r?.success && Array.isArray(r.data))
      for (const a of r.data) add(a?.address, a?.symbol, a?.name, 'Solscan');
  }
  const remaining = () => ids.filter((id) => !found.has(id));
  if (config.helius && found.size < ids.length) {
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
  // existing revision requires external lookups only for unresolved mints.
  const candidates =
    mode === 'saved'
      ? assets.filter((a) => !a.symbolSource || !a.symbol || a.symbol === missingSymbol(a.mint))
      : assets;
  const ids = [...new Set(candidates.map((a) => a.mint))].filter(
    (id) => !canonicalSymbol(id) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id),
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
    const meta = cache.get(a.mint)?.value;
    a.symbol =
      canonicalSymbol(a.mint) ??
      meta?.symbol ??
      (a.symbolSource ? a.symbol : missingSymbol(a.mint));
    if (meta) {
      a.symbolSource = meta.source;
      if (meta.name) a.name = meta.name;
    }
  }
}

import { WSOL } from '../../packages/core/types.js';
import { provider } from './gecko.js';
import { config } from './config.js';
import { Provider } from './provider.js';

const cache = new Map<string, { until: number; value: Promise<unknown> }>();
function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value as Promise<T>;
  const value: Promise<T> = load().then((v) => {
    const entry = cache.get(key);
    if (v === null && entry?.value === value) entry.until = Date.now() + 60000;
    return v;
  });
  cache.delete(key);
  cache.set(key, { until: Date.now() + ttl, value });
  while (cache.size > 3000) cache.delete(cache.keys().next().value!);
  return value;
}
const number = (v: unknown) => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
async function get(path: string, coin = false) {
  const { base, headers } = provider();
  const root = coin
    ? config.coinGeckoKey
      ? base.replace(/\/onchain$/, '')
      : 'https://api.coingecko.com/api/v3'
    : base;
  try {
    const r = await fetch(root + path, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5500),
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
const token = (mint: string) => '/networks/solana/tokens/' + mint;
async function current(mint: string) {
  const native = mint === 'SOL',
    address = native ? WSOL : mint;
  const [raw, sol] = await Promise.all([
    get(token(address)),
    native
      ? get(
          '/coins/solana?localization=false&tickers=false&community_data=false&developer_data=false',
          true,
        )
      : null,
  ]);
  const a = raw?.data?.attributes?.address === address ? raw.data.attributes : null;
  const market = sol?.id === 'solana' ? sol.market_data : null;
  const coin = native
    ? 'solana'
    : typeof a?.coingecko_coin_id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(a.coingecko_coin_id)
      ? a.coingecko_coin_id
      : null;
  return {
    asOf: Math.floor(Date.now() / 1000),
    coin,
    source: provider().source,
    price: number(native ? market?.current_price?.usd : a?.price_usd),
    cap: number(native ? market?.market_cap?.usd : a?.market_cap_usd),
    fdv: number(native ? market?.fully_diluted_valuation?.usd : a?.fdv_usd),
    liquidity: number(a?.total_reserve_in_usd),
    volume: number(native ? market?.total_volume?.usd : a?.volume_usd?.h24),
  };
}
type Birth = { time: number; signature?: string; kind: 'mint' | 'launch' | 'observed' };
async function birth(mint: string): Promise<Birth | null> {
  if (mint === 'SOL') return { time: Date.parse('2020-03-16T00:00:00Z') / 1000, kind: 'launch' };
  if (!config.helius) return null;
  try {
    const result = await Promise.race([
      new Provider(4).rpc('getTransactionsForAddress', [
        mint,
        {
          transactionDetails: 'full',
          encoding: 'jsonParsed',
          sortOrder: 'asc',
          limit: 5,
          commitment: 'finalized',
          maxSupportedTransactionVersion: 1,
          filters: { tokenAccounts: 'none' },
        },
      ]),
      ageDeadline(),
    ]);
    let first: Birth | null = null;
    for (const tx of result.data) {
      if (!Number.isInteger(tx.blockTime) || !tx.meta || tx.meta.err) continue;
      const evidence = { time: tx.blockTime, signature: tx.transaction.signatures[0] };
      first ??= { ...evidence, kind: 'observed' };
      for (const ix of [
        ...tx.transaction.message.instructions,
        ...(tx.meta.innerInstructions ?? []).flatMap((g: any) => g.instructions),
      ]) {
        if (
          ['spl-token', 'spl-token-2022'].includes(ix.program) &&
          ['initializeMint', 'initializeMint2'].includes(ix.parsed?.type) &&
          ix.parsed.info?.mint === mint
        )
          return { ...evidence, kind: 'mint' };
      }
    }
    return first;
  } catch {
    return null;
  }
}
function ageDeadline(): Promise<never> {
  return new Promise((_, reject) => setTimeout(reject, 6000).unref());
}
type Quote = { price: number; time: number; kind: 'minute' | 'sample'; source: string };
async function historical(mint: string, at: number, coin: string | null) {
  const series: Quote[] = [];
  const end = Math.floor(at / 60) * 60;
  const from = at - 21600,
    to = Math.min(at + 21600, Math.floor(Date.now() / 1000));
  // A candle becomes available at its close. Keep later observations for display only.
  const [raw, r] = await Promise.all([
    mint === 'SOL'
      ? null
      : get(
          token(mint) +
            '/ohlcv/minute?currency=usd&aggregate=1&limit=181&before_timestamp=' +
            Math.min(end + 3600, to),
        ),
    coin
      ? get(
          '/coins/' +
            coin +
            '/market_chart/range?vs_currency=usd&from=' +
            from +
            '&to=' +
            to +
            '&precision=full',
          true,
        )
      : null,
  ]);
  function add(time: number, value: unknown, kind: Quote['kind'], source: string) {
    const price = number(value);
    if (price && Number.isFinite(time) && time >= from && time <= to)
      series.push({ time, price, kind, source });
  }
  const meta = raw?.meta;
  if (
    meta?.base?.address === mint ||
    meta?.quote?.address === mint ||
    meta?.token?.address === mint
  ) {
    const bars = raw.data?.attributes?.ohlcv_list;
    if (Array.isArray(bars))
      for (const b of bars)
        if (Array.isArray(b) && Number.isInteger(b[0]))
          add(b[0] + 60, b[4], 'minute', provider().source);
  }
  if (Array.isArray(r?.prices))
    for (const p of r.prices)
      if (Array.isArray(p) && Number.isFinite(p[0])) add(p[0] / 1000, p[1], 'sample', 'CoinGecko');
  series.sort((a, b) => a.time - b.time);
  const quote = series.filter((p) => p.time <= at && at - p.time <= 7200).at(-1) ?? null;
  return { quote, series };
}
export async function tokenMarket(mint: string, at?: number) {
  const market = cached('now:' + mint, 60000, () => current(mint));
  const [now, origin, history] = await Promise.all([
    market,
    cached('age:' + mint, 3600000, () => birth(mint)),
    at
      ? market.then((m) =>
          cached('then:' + mint + ':' + at, 300000, () => historical(mint, at, m.coin)),
        )
      : null,
  ]);
  return { now, origin, quote: history?.quote ?? null, series: history?.series ?? [] };
}

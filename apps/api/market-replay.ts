import { z } from 'zod';
import { marketMint, type MarketReplay } from '../../packages/core/market-replay.js';
import type { NormalizedTransaction } from '../../packages/core/types.js';
import { config } from './config.js';

const minute = 60;
const radius = 30;
const price = z.number().positive();
const candle = z.tuple([
  z.number().int().nonnegative(),
  price,
  price,
  price,
  price,
  z.number().nonnegative(),
]);
const token = z.object({ address: z.string() });
const chart = z.object({
  data: z.object({ attributes: z.object({ ohlcv_list: z.array(candle) }) }),
  meta: z.object({ base: token, quote: token }),
});
const problem = (message: string, statusCode = 502) =>
  Object.assign(new Error(message), { statusCode });

function provider() {
  if (!config.coinGeckoKey)
    return {
      source: 'GeckoTerminal' as const,
      base: 'https://api.geckoterminal.com/api/v2',
      headers: new Headers(),
    };
  const plan = config.coinGeckoPlan;
  if (plan !== 'pro' && plan !== 'demo')
    throw problem('Set COINGECKO_API_PLAN to pro or demo.', 503);
  return {
    source: 'CoinGecko' as const,
    base: 'https://' + (plan === 'pro' ? 'pro-api' : 'api') + '.coingecko.com/api/v3/onchain',
    headers: new Headers({ ['x-cg-' + plan + '-api-key']: config.coinGeckoKey }),
  };
}

async function load(
  pool: string,
  input: string,
  output: string,
  start: number,
): Promise<MarketReplay> {
  const { source, base, headers } = provider();
  const end = start + (radius + 1) * minute;
  const url = new URL(
    base + '/networks/solana/pools/' + encodeURIComponent(pool) + '/ohlcv/minute',
  );
  url.search = new URLSearchParams({
    currency: 'token',
    token: 'base',
    aggregate: '1',
    include_empty_intervals: 'false',
    before_timestamp: String(end - 1),
    limit: String(2 * radius + 1),
  }).toString();
  const response = await fetch(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
  }).catch(() => {
    throw problem(source + ' could not be reached. Retry the chart.');
  });
  if (!response.ok) {
    if (response.status === 429)
      throw problem(source + ' request limit reached. Retry in a minute.', 429);
    if (response.status === 404) throw problem(source + ' has no chart for this pool.', 404);
    if (response.status === 401 || response.status === 403)
      throw problem(source + ' denied access. Check the API plan, key and available history.');
    throw problem(source + ' could not provide this chart (HTTP ' + response.status + ').');
  }
  const parsed = chart.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw problem(source + ' returned an unreadable pool chart.');
  const { data, meta } = parsed.data;
  const baseMint = meta.base.address,
    quoteMint = meta.quote.address;
  if (!(
    (baseMint === input && quoteMint === output) ||
    (baseMint === output && quoteMint === input)
  ))
    throw problem(
      source + ' lists different mints for the recorded pool. Price comparison unavailable.',
    );

  const seen = new Set<number>();
  const candles = data.attributes.ohlcv_list
    .filter(([time]) => time >= start - radius * minute && time < end)
    .map(([time, open, high, low, close, volumeQuote]) => {
      if (
        time % minute ||
        seen.has(time) ||
        high < Math.max(open, close) ||
        low > Math.min(open, close)
      )
        throw problem(source + ' returned inconsistent candles.');
      seen.add(time);
      return { time, open, high, low, close, volumeQuote };
    })
    .sort((a, b) => a.time - b.time);
  if (!candles.length)
    throw problem(
      source + ' has no minute candles near this swap within the available history.',
      404,
    );
  // before_timestamp can include the entire containing candle, even trades after the swap.
  const previous = candles.filter((c) => c.time + minute <= start).at(-1);
  return {
    pool,
    baseMint,
    quoteMint,
    source,
    sourceUrl: 'https://www.geckoterminal.com/solana/pools/' + encodeURIComponent(pool),
    intervalSeconds: minute,
    candles,
    reference: previous && { time: previous.time, close: previous.close },
    fetchedAt: Math.floor(Date.now() / 1000),
  };
}

const cache = new Map<string, { expires: number; result: MarketReplay }>();
const pending = new Map<string, Promise<MarketReplay>>();
export async function marketReplay(tx: NormalizedTransaction, actionId: string) {
  const swap = tx.actions.find((a) => a.id === actionId)?.poolSwap;
  if (tx.failed || !swap?.pool)
    throw problem('No verified trading pool for this instruction.', 404);
  const input = tx.events.find((e) => e.id === swap.input)?.asset.mint;
  const output = tx.events.find((e) => e.id === swap.output)?.asset.mint;
  if (!input || !output || input === output) throw problem('Both swap mints are required.', 422);
  if (tx.time === null || !Number.isSafeInteger(tx.time))
    throw problem('Swap time unavailable.', 422);
  const start = Math.floor(tx.time / minute) * minute;
  const mints = [marketMint(input), marketMint(output)] as const;
  const key = [swap.pool, ...[...mints].sort(), start].join('/');
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  const existing = pending.get(key);
  if (existing) return existing;
  if (pending.size >= 8) throw problem('Market history is busy. Retry shortly.', 503);
  const request = load(swap.pool, ...mints, start);
  pending.set(key, request);
  try {
    const result = await request;
    const ttl = start + 3600 > result.fetchedAt ? 60 : 3600;
    cache.set(key, { expires: Date.now() + ttl * 1000, result });
    if (cache.size > 512) cache.delete(cache.keys().next().value!);
    return result;
  } finally {
    pending.delete(key);
  }
}

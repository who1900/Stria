import { Provider, registry } from './provider.js';
import { config } from './config.js';
import { normalize } from '../../packages/core/normalize.js';
import { marketReplay } from './market-replay.js';
import { marketMint } from '../../packages/core/market-replay.js';
import type { Action, NormalizedTransaction as Tx } from '../../packages/core/types.js';

type Trade = {
  time: number;
  price: number;
  signature: string;
  slot: number;
  index: number;
  order: number;
  volume: number;
};
export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  count?: number;
  volumeQuote?: number;
  last?: Trade;
};
export function closedBars(trades: Trade[], start: number) {
  const bars = new Map<number, Bar>();
  for (const t of trades) {
    const time = Math.floor(t.time / 60) * 60;
    if (time >= start) continue;
    const b = bars.get(time) ?? {
      time,
      open: t.price,
      high: t.price,
      low: t.price,
      close: t.price,
      count: 0,
    };
    b.high = Math.max(b.high, t.price);
    b.low = Math.min(b.low, t.price);
    b.close = t.price;
    b.count = (b.count ?? 0) + 1;
    b.volumeQuote = (b.volumeQuote ?? 0) + t.volume;
    b.last = t;
    bars.set(time, b);
  }
  return [...bars.values()];
}
function sides(tx: Tx, a: Action) {
  const input = tx.events.find((e) => e.id === a.poolSwap?.input),
    output = tx.events.find((e) => e.id === a.poolSwap?.output);
  if (!input || !output || !Number(input.amount) || !Number(output.amount))
    throw Error('Missing swap legs');
  return {
    input,
    output,
    price:
      (Number(output.amount) / Number(input.amount)) *
      10 ** (input.asset.decimals - output.asset.decimals),
  };
}
const order = (a: Pick<Trade, 'slot' | 'index'>, b: Pick<Trade, 'slot' | 'index'>) =>
  a.slot - b.slot || a.index - b.index;
// Scan the exact vault to skip oracle updates. Refuse truncated, unordered or
// undecoded windows instead of presenting the last decoded row as a close.
async function scan(tx: Tx, a: Action) {
  const { input, output } = sides(tx, a),
    pool = a.poolSwap!.pool!,
    vault = input.target;
  const start = Math.floor(tx.time! / 60) * 60;
  if (!config.helius || !vault || vault.startsWith('system:'))
    throw Error('Indexed history unavailable');
  const p = new Provider(12),
    seen = new Set<string>(),
    trades: Trade[] = [];
  let cursor: string | undefined, target: { slot: number; index: number } | undefined;
  for (let page = 0; page < 6; page++) {
    const r = await p.rpc('getTransactionsForAddress', [
      vault,
      {
        transactionDetails: 'full',
        encoding: 'jsonParsed',
        sortOrder: 'desc',
        limit: 100,
        commitment: 'finalized',
        maxSupportedTransactionVersion: 1,
        filters: {
          blockTime: { gte: start - 180, lte: tx.time },
          status: 'succeeded',
          tokenAccounts: 'none',
        },
        ...(cursor ? { paginationToken: cursor } : {}),
      },
    ]);
    for (const raw of r.data) {
      const signature = raw.transaction.signatures[0],
        slot = raw.slot,
        index = raw.transactionIndex,
        time = raw.blockTime;
      if (
        !Number.isSafeInteger(index) ||
        !Number.isSafeInteger(slot) ||
        !Number.isSafeInteger(time) ||
        seen.has(signature)
      )
        throw Error('Unordered history');
      seen.add(signature);
      if (signature === tx.signature) {
        target = { slot, index };
        continue;
      }
      if (target && order({ slot, index }, target) >= 0) continue;
      const calls = [
        ...raw.transaction.message.instructions,
        ...(raw.meta.innerInstructions ?? []).flatMap((g: any) => g.instructions),
      ].filter((i) => i.programId === a.program && i.accounts?.includes(pool));
      if (!calls.length) continue;
      const n = normalize(raw, registry.programs, registry.tips);
      const legs = n.actions.filter((x) => x.program === a.program && x.poolSwap?.pool === pool);
      if (legs.length !== calls.length || n.failed) throw Error('Incomplete pool decoding');
      for (const l of legs) {
        const s = sides(n, l),
          forward = s.input.asset.mint === input.asset.mint;
        if (
          (forward ? s.output : s.input).asset.mint !== output.asset.mint ||
          (forward ? s.input : s.output).asset.mint !== input.asset.mint
        )
          throw Error('Pool pair mismatch');
        trades.push({
          signature,
          slot,
          index,
          time,
          order: n.events.indexOf(s.output),
          volume: Number((forward ? s.output : s.input).amount) / 10 ** output.asset.decimals,
          price: forward ? s.price : 1 / s.price,
        });
      }
    }
    cursor = r.paginationToken;
    if (!cursor) break;
  }
  if (cursor || !target) throw Error('Incomplete vault window');
  const prior = trades
    .filter((t) => order(t, target!) < 0 && t.time <= tx.time!)
    .sort((a, b) => order(a, b) || a.order - b.order);
  return { source: 'Solana · Helius', bars: closedBars(prior, start), latest: prior.at(-1) };
}
const scans = new Map<string, { until: number; promise: ReturnType<typeof scan> }>();
function reconstruct(tx: Tx, a: Action) {
  const key = tx.signature + ':' + a.path;
  const hit = scans.get(key);
  if (hit && hit.until > Date.now()) return hit.promise;
  const promise = scan(tx, a).catch((error) => {
    scans.delete(key);
    throw error;
  });
  scans.set(key, { until: Date.now() + 600000, promise });
  if (scans.size > 128) scans.delete(scans.keys().next().value!);
  return promise;
}
export async function replayWithHistory(
  tx: Tx,
  id: string,
): Promise<import('../../packages/core/market-replay.js').MarketReplay> {
  let original: unknown, partial: Awaited<ReturnType<typeof marketReplay>> | undefined;
  try {
    partial = await marketReplay(tx, id);
    if (partial.reference) return partial;
  } catch (e) {
    original = e;
  }
  const a = tx.actions.find((x) => x.id === id);
  if (a?.poolSwap?.pool && !tx.failed && tx.time) {
    const result = await reconstruct(tx, a).catch(() => null);
    if (result?.bars.length) {
      const { input, output } = sides(tx, a);
      const candles = result.bars.map((b) => ({ ...b, volumeQuote: b.volumeQuote! }));
      const last = candles.at(-1)!;
      return {
        pool: a.poolSwap.pool,
        source: 'Solana · Helius',
        sourceUrl: 'https://solscan.io/account/' + a.poolSwap.pool,
        baseMint: marketMint(input.asset.mint),
        quoteMint: marketMint(output.asset.mint),
        intervalSeconds: 60,
        candles,
        reference: { time: last.time, close: last.close },
        fetchedAt: Math.floor(Date.now() / 1000),
      };
    }
  }
  if (partial) return partial;
  throw original;
}
async function branch(tx: Tx, a: Action) {
  const { input, output, price } = sides(tx, a);
  const info = {
    pool: a.poolSwap!.pool!,
    venue: a.protocol || 'Pool',
    path: a.path,
    input: input.amount,
    output: output.amount,
    price,
    from: input.asset.mint,
    to: output.asset.mint,
  };
  try {
    const chart = await marketReplay(tx, a.id);
    if (chart.reference) {
      const direct = chart.baseMint === marketMint(input.asset.mint);
      const bars: Bar[] = chart.candles.map((b) =>
        direct
          ? b
          : {
              time: b.time,
              open: 1 / b.open,
              close: 1 / b.close,
              high: 1 / b.low,
              low: 1 / b.high,
            },
      );
      return { ...info, source: chart.source, bars, latest: undefined };
    }
  } catch {
    /* Missing or unusable provider history can be recovered from the vault. */
  }
  try {
    return { ...info, ...(await reconstruct(tx, a)) };
  } catch {
    return { ...info, source: 'No complete pool history', bars: [] as Bar[], latest: undefined };
  }
}
async function load(signature: string, path: string, stage: boolean) {
  const raw = await new Provider(4).rpc('getTransaction', [
    signature,
    { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 },
  ]);
  if (!raw || raw.transaction.signatures[0] !== signature) return [];
  const tx = normalize(raw, registry.programs, registry.tips);
  if (tx.failed || !tx.time) return [];
  const root = tx.actions.find((a) => a.path === path);
  if (!root) return [];
  const legs = tx.actions.filter(
    (a) => a.poolSwap?.pool && (stage ? a === root : a === root || a.path.startsWith(path + '.')),
  );
  if (!legs.length || legs.length > 8) return [];
  const rows: Awaited<ReturnType<typeof branch>>[] = [];
  for (let i = 0; i < legs.length; i += 2)
    rows.push(...(await Promise.all(legs.slice(i, i + 2).map((a) => branch(tx, a)))));
  return rows;
}
const cache = new Map<string, { until: number; promise: ReturnType<typeof load> }>();
let active = 0;
export function poolReference(signature: string, path: string, stage: boolean) {
  const key = signature + ':' + path + ':' + stage,
    hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.promise;
  if (active >= 4) throw Object.assign(Error('Pool history busy'), { statusCode: 503 });
  active++;
  const promise = load(signature, path, stage)
    .catch((e) => {
      cache.delete(key);
      throw e;
    })
    .finally(() => {
      active--;
    });
  cache.set(key, { until: Date.now() + 600000, promise });
  if (cache.size > 256) cache.delete(cache.keys().next().value!);
  return promise;
}

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { marketReplay } from '../apps/api/market-replay.js';
import { config } from '../apps/api/config.js';
import { normalize } from '../packages/core/normalize.js';

test('Market Replay pins the exact pool, uses quote units and excludes the execution candle from the reference', async (t) => {
  const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
  const tx = normalize(
    JSON.parse(readFileSync('tests/fixtures/raydium-cpmm.json', 'utf8')),
    registry.programs,
    registry.tips,
  );
  const action = tx.actions.find((a) => a.poolSwap)!;
  const { pool, input, output } = action.poolSwap!;
  const mint = (id: string) => tx.events.find((e) => e.id === id)!.asset.mint;
  const minute = Math.floor(tx.time! / 60) * 60;
  const meta = { base: { address: mint(output) }, quote: { address: mint(input) } };
  const bars = [
    [minute, 3, 8, 2, 7, 22],
    [minute - 120, 2, 4, 1, 3, 17],
    [minute - 1860, 1, 1, 1, 1, 1],
  ];
  const original = { coinGeckoKey: config.coinGeckoKey, coinGeckoPlan: config.coinGeckoPlan };
  t.after(() => {
    Object.assign(config, original);
  });
  config.coinGeckoPlan = 'pro';
  config.coinGeckoKey = 'test-placeholder';
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    calls++;
    assert.equal(url.hostname, 'pro-api.coingecko.com');
    assert.equal(url.pathname, '/api/v3/onchain/networks/solana/pools/' + pool + '/ohlcv/minute');
    assert.equal(url.searchParams.get('currency'), 'token');
    assert.equal(url.searchParams.get('token'), 'base');
    assert.equal(url.searchParams.has('x_cg_pro_api_key'), false);
    assert.equal(new Headers(options.headers).get('x-cg-pro-api-key'), 'test-placeholder');
    return Response.json({ meta, data: { attributes: { ohlcv_list: bars } } });
  });
  const [market] = await Promise.all([marketReplay(tx, action.id), marketReplay(tx, action.id)]);
  assert.equal(calls, 1);
  assert.equal(market.source, 'CoinGecko');
  assert.equal(market.baseMint, mint(output));
  assert.deepEqual(
    market.candles.map((c) => c.volumeQuote),
    [17, 22],
  );
  assert.deepEqual(market.reference, { time: minute - 120, close: 3 });
  const later = { ...tx, time: minute + 60 };
  meta.quote.address = mint(output);
  await assert.rejects(marketReplay(later, action.id), /different mints/);
  meta.quote.address = mint(input);
  assert.deepEqual((await marketReplay(later, action.id)).reference, { time: minute, close: 7 });
  assert.equal(
    (await marketReplay({ ...tx, time: minute - 120 }, action.id)).reference?.time,
    minute - 1860,
  );
  bars.pop();
  assert.equal((await marketReplay({ ...tx, time: minute - 180 }, action.id)).reference, undefined);
  await assert.rejects(
    marketReplay({ ...tx, time: minute + 3600 }, action.id),
    /no minute candles/,
  );
});

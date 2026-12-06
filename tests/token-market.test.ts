import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenMarket } from '../apps/api/token-market.js';
import { config } from '../apps/api/config.js';
import { Provider } from '../apps/api/provider.js';
import { WSOL } from '../packages/core/types.js';

test('market card uses only closed candles, verifies mint creation and separates FDV from market cap', async (t) => {
  const saved = { ...config };
  t.after(() => {
    Object.assign(config, saved);
  });
  Object.assign(config, { helius: 'test', coinGeckoKey: 'test', coinGeckoPlan: 'pro' });
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    at = 1800000015;
  let calls = 0;
  t.mock.method(Provider.prototype, 'rpc', async () => ({
    data: [
      {
        blockTime: 1600000000,
        transaction: { signatures: ['init'], message: { instructions: [] } },
        meta: {
          err: null,
          innerInstructions: [
            {
              instructions: [
                { program: 'spl-token', parsed: { type: 'initializeMint2', info: { mint } } },
              ],
            },
          ],
        },
      },
    ],
  }));
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++;
    if (url.includes('ohlcv'))
      return Response.json({
        meta: { base: { address: mint } },
        data: {
          attributes: {
            ohlcv_list: [
              [1800000000, 0, 0, 0, 99],
              [1799999940, 0, 0, 0, 2],
            ],
          },
        },
      });
    return Response.json({
      data: {
        attributes: {
          address: mint,
          market_cap_usd: null,
          fdv_usd: '420',
          volume_usd: { h24: '0' },
          total_reserve_in_usd: '30',
        },
      },
    });
  });
  const [r] = await Promise.all([tokenMarket(mint, at), tokenMarket(mint, at)]);
  assert.equal(calls, 2);
  assert.equal(r.quote?.price, 2);
  assert.equal(r.quote?.time, 1800000000);
  assert.equal(r.now.cap, null);
  assert.equal(r.now.fdv, 420);
  assert.equal(r.now.volume, 0);
  assert.equal(r.now.liquidity, 30);
  assert.equal(r.origin?.kind, 'mint');
});
test('reject unrelated candles, stale and future samples, and never use wrapped capitalization for native SOL', async (t) => {
  const saved = { ...config };
  t.after(() => {
    Object.assign(config, saved);
  });
  Object.assign(config, { helius: '', coinGeckoKey: 'test', coinGeckoPlan: 'pro' });
  const at = 1800000015;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('ohlcv'))
      return Response.json({
        meta: { base: { address: 'other' } },
        data: { attributes: { ohlcv_list: [[1799999940, 0, 0, 0, 100]] } },
      });
    if (url.includes('market_chart'))
      return Response.json({
        prices: [
          [(at + 1) * 1000, 999],
          [(at - 7201) * 1000, 222],
          [(at - 300) * 1000, 45],
        ],
      });
    if (url.includes('/coins/solana?'))
      return Response.json({ id: 'solana', market_data: { market_cap: { usd: 500 } } });
    return Response.json({
      data: {
        attributes: {
          address: WSOL,
          coingecko_coin_id: 'wrapped-solana',
          market_cap_usd: '9',
          total_reserve_in_usd: '42',
        },
      },
    });
  });
  const wrapped = await tokenMarket(WSOL, at),
    native = await tokenMarket('SOL');
  assert.equal(wrapped.quote?.price, 45);
  assert.equal(wrapped.now.cap, 9);
  assert.equal(wrapped.origin, null);
  assert.equal(native.now.cap, 500);
  assert.equal(native.now.liquidity, 42);
  assert.equal(native.quote, null);
});

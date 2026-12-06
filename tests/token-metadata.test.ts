import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTokenSymbols } from '../apps/api/token-metadata.js';
import { tokenImage, trustedImage } from '../apps/api/token-image.js';
import { config } from '../apps/api/config.js';
import { conflictingTicker } from '../packages/core/token-symbol.js';
import { WSOL, type NormalizedTransaction, type Asset } from '../packages/core/types.js';
const image = 'https://coin-images.coingecko.com/coins/images/1/large/example.png?123';
test('Gecko enriches saved mints in batches, keeps WSOL distinct and rejects cross-chain matches', async (t) => {
  const saved = { ...config };
  t.after(() => {
    Object.assign(config, saved);
  });
  Object.assign(config, { coinGeckoKey: 'test', coinGeckoPlan: 'pro', helius: '', solscan: '' });
  const assets: Asset[] = [
    WSOL,
    ...Array.from(
      { length: 32 },
      (_, i) => 'B'.repeat(31) + '123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i],
    ),
  ].map((mint) => ({
    mint,
    id: mint,
    program: 'test',
    decimals: 9,
    symbol: 'old',
    symbolSource: 'previous',
  }));
  const txs = [
    { events: assets.map((asset) => ({ asset })), balances: [] },
  ] as unknown as NormalizedTransaction[];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://tokens.coingecko.com/solana/all.json')
      return Response.json({
        tokens: [{ address: assets[2].mint, symbol: 'LIST', logoURI: image }],
      });
    if (!url.includes('/tokens/multi/')) return Response.json([]);
    calls++;
    assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'), 'test');
    const batch = url.split('/').pop()!.split(',');
    assert.ok(batch.length <= 30);
    return Response.json({
      data: batch.reverse().map((address) => ({
        type: 'token',
        id: (address === assets[1].mint ? 'eth_' : 'solana_') + address,
        attributes: {
          address,
          symbol: address === WSOL ? 'SOL' : address === assets[2].mint ? '[invalid]' : 'USDC',
          name: 'Example',
          image_url: image,
          decimals: 2,
        },
      })),
    });
  });
  await Promise.all([resolveTokenSymbols(txs, 'saved'), resolveTokenSymbols(txs)]);
  assert.equal(calls, 2);
  assert.equal(assets[0].symbol, 'WSOL');
  assert.equal(assets[0].gecko?.symbol, 'SOL');
  assert.equal(assets[1].symbol, 'old');
  assert.equal(assets[2].symbol, 'LIST');
  assert.equal(assets[2].gecko?.image, image);
  assert.equal(assets[3].gecko?.image, image);
  assert.equal(assets[3].decimals, 9);
  assert.ok(conflictingTicker(assets[3].mint, assets[3].symbol));
  assert.ok(!conflictingTicker(WSOL, 'WSOL'));
});
test('image proxy refuses foreign URLs, redirects and disguised SVG', async (t) => {
  for (const url of [
    'http://localhost/',
    image.replace('.com/', '.com.evil.org/'),
    image + '.svg',
    image.replace('example', '%2f'),
  ])
    assert.equal(trustedImage(url), undefined);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++;
    assert.equal(init.redirect, 'error');
    return new Response('<svg/>', { headers: { 'content-type': 'image/png' } });
  });
  assert.equal(await tokenImage(image), undefined);
  assert.ok(calls > 0);
});

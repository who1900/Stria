import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { parseSearch } from '../packages/core/search.js';
import { api } from '../apps/web/src/api.js';

test('search accepts complete addresses and explorer links, rejects wrong networks and truncated input', () => {
  const address = 'So11111111111111111111111111111111111111112';
  assert.deepEqual(parseSearch(`  ${address}\n`), { kind: 'wallet', value: address });
  assert.deepEqual(parseSearch(`https://solscan.io/account/${address}`), {
    kind: 'wallet',
    value: address,
  });
  assert.throws(
    () => parseSearch(`https://explorer.solana.com/address/${address}?cluster=devnet`),
    /Mainnet/,
  );
  assert.throws(() => parseSearch('So111…11112'), /complete Solana/);
  assert.throws(() => parseSearch('0x1234567890abcdef'), /complete Solana/);
});

test('frontend request helper sends an empty DELETE that Fastify can parse', async () => {
  const app = Fastify();
  app.delete('/api/shares/test', async () => ({ revoked: true }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url, options) => {
    const response = await app.inject({
      method: options?.method as 'DELETE',
      url: String(url),
      headers: Object.fromEntries(new Headers(options?.headers)),
    });
    return new Response(response.body, { status: response.statusCode });
  }) as typeof fetch;
  try {
    assert.deepEqual(await api('/shares/test', { method: 'DELETE' }), { revoked: true });
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

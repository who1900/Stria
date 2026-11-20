import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalogLabels, withCatalog } from '../apps/api/address-catalog.js';
import { normalize } from '../packages/core/normalize.js';
import type { Snapshot } from '../packages/core/types.js';

test('catalog matches exact mainnet keys and scopes evidence to the loaded transaction', () => {
  const kucoin = 'F7nqmScTgLEGqB13dg2VQeURpk7htKvkdcxK5fXZGoqk';
  assert.match(catalogLabels(kucoin)[0].label, /kucoin/i);
  assert.deepEqual(catalogLabels(kucoin.toLowerCase()), []);
  const tx = normalize(
    JSON.parse(readFileSync('tests/fixtures/debridge-dln.json', 'utf8')),
    [],
    [],
  );
  const trace = withCatalog({ transactions: [tx], labels: [] } as unknown as Snapshot);
  assert.ok(
    trace.labels.some(
      (l) =>
        l.address === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' &&
        l.catalogRole === 'Token mint',
    ),
  );
  assert.ok(!trace.labels.some((l) => l.address === kucoin));
  assert.deepEqual(withCatalog(trace), trace);
  assert.ok(
    !catalogLabels('So11111111111111111111111111111111111111112').some(
      (l) => l.catalogRole === 'Staking',
    ),
  );
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { packJournalPage, unpackJournalPage } from '../packages/core/journal.js';
import { normalize } from '../packages/core/normalize.js';
import type { CaseOpening } from '../packages/core/case-opening.js';
import type { NormalizedTransaction } from '../packages/core/types.js';
import { readJournal } from '../apps/web/src/evidence-journal.js';

function capturedTransaction() {
  const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
  return normalize(
    JSON.parse(readFileSync('tests/fixtures/kamino-collateral.json', 'utf8')),
    registry.programs,
    registry.tips,
  );
}
test('independent wire pages round-trip exact transaction evidence at a resumed offset', () => {
  const tx = capturedTransaction();
  const second = structuredClone(tx);
  second.events[0] = {
    ...second.events[0],
    signature: 'legacy-signature',
    id: 'external-id',
    actionId: 'external-action',
    asset: { ...second.events[0].asset, symbol: 'Earlier observation' },
  };
  for (const [offset, batch] of [
    [0, [tx, second]],
    [64, [second]],
  ] as const) {
    const wire = JSON.parse(JSON.stringify(packJournalPage([...batch], offset)));
    assert.equal(wire.offset, offset);
    assert.ok(wire.assets.length < tx.events.length + tx.balances.length);
    assert.deepEqual(unpackJournalPage(wire), JSON.parse(JSON.stringify(batch)));
    wire.transactions[0].events[0].asset = wire.assets.length;
    assert.throws(() => unpackJournalPage(wire), /dictionary reference/);
  }
});

test('opening retries an interrupted packed journal at the last accepted offset, including on an older server', async (t) => {
  const tx = capturedTransaction(),
    other = { ...tx, signature: 'second-saved-signature' };
  const preview: CaseOpening = {
    id: 'case',
    revision: 14,
    title: 'Saved route',
    scope: 'Saved path',
    scopeCount: 0,
    movements: [],
    total: 2,
    coverage: { complete: 0, partial: 0 },
  };
  const saved: NormalizedTransaction[] = [],
    offsets: number[] = [];
  const progress: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url, 'http://localhost');
    assert.equal(u.pathname, '/api/public/share%2Ftoken/journal');
    assert.equal(u.searchParams.get('revision'), '14');
    const offset = Number(u.searchParams.get('offset'));
    offsets.push(offset);
    const header = { metadata: { id: preview.id, revision: preview.revision }, offset, total: 2 };
    const records =
      offset === 0
        ? [header, packJournalPage([tx], 0)]
        : [header, { offset, transactions: [other] }, { complete: true, total: 2 }];
    return new Response(records.map((r) => JSON.stringify(r) + '\n').join(''));
  });
  const open = () =>
    readJournal(
      preview,
      saved,
      new AbortController().signal,
      (n) => progress.push(n),
      'share/token',
    );
  await assert.rejects(open(), /interrupted/);
  assert.deepEqual(saved, JSON.parse(JSON.stringify([tx])));
  assert.deepEqual((await open()).transactions, JSON.parse(JSON.stringify([tx, other])));
  assert.deepEqual(offsets, [0, 1]);
  assert.deepEqual(progress, [1, 2]);
});

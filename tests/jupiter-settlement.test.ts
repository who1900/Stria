import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { marketRoutes, nonPoolReasons } from '../packages/core/market-route.js';
import { savedExecution } from '../apps/web/src/market-map.js';
import type { Snapshot } from '../packages/core/types.js';

const reg = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const cases = JSON.parse(readFileSync('tests/fixtures/jupiter-settlement.json', 'utf8'));
const decode = (raw: unknown) => normalize(raw, reg.programs, reg.tips);

test('DLMM host rebate and output can hit the same account. Require the emitted fee amount.', () => {
  const [r] = marketRoutes(decode(cases[0]));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(
    r.receipts.map((e) => e.amount),
    ['61158329'],
  );
  assert.match(r.legs[2].action.poolSwap.hostRebate!, /:1\.10:/);
  const raw = structuredClone(cases[0]);
  raw.meta.innerInstructions[0].instructions[8].data = '1';
  const [partial] = marketRoutes(decode(raw));
  assert.ok(partial.warnings.length);
  assert.equal(partial.legs.length, 2);
});

test('Only a reconciled round trip can override an unused declared source or destination', () => {
  for (const raw of cases.slice(1, 3)) {
    const tx = decode(raw),
      [r] = marketRoutes(tx);
    assert.ok(r.circularSettlement);
    assert.equal(r.inputs[0].source, r.receipts[0].target);
    const balance = tx.balances.find(
      (b) => b.account === r.inputs[0].source && b.asset.id === r.inputs[0].asset.id,
    )!;
    balance.post = String(BigInt(balance.post) + 1n);
    const [unverified] = marketRoutes(tx);
    assert.ok(!unverified.circularSettlement);
    assert.ok(!unverified.inputs.length || !unverified.receipts.length);
  }
});

test('A temporary account wraps gross sale proceeds, pays a fee and refunds only the remaining principal plus rent', () => {
  const tx = decode(cases[3]),
    [r] = marketRoutes(tx);
  assert.deepEqual(
    r.receipts.map((e) => [e.kind, e.amount]),
    [['wrap', '14278969']],
  );
  assert.deepEqual(
    tx.events.filter((e) => e.path === '4').map((e) => [e.kind, e.amount]),
    [
      ['close', '1488440'],
      ['unwrap', '14207575'],
    ],
  );
  assert.equal(tx.events.find((e) => e.path === '3.8')?.amount, '71394');
});

test('UnwrapLamports precedes the curve payment and preserves saved event IDs when upgrading', () => {
  const raw = cases[4],
    tx = decode(raw),
    [r] = marketRoutes(tx);
  assert.equal(r.legs.length, 4);
  assert.ok(r.legs.every((l) => l.receipts[0]?.amount === '2421441210639'));
  const unwrap = tx.events.find((e) => e.kind === 'unwrap')!;
  assert.equal(unwrap.path, '3.12');
  assert.equal(unwrap.amount, '142779754');
  const ids = tx.events.map((e) => e.id).sort();
  // Reproduce the former assignment of principal to the later account closure.
  unwrap.path = '4';
  tx.poolDecoderVersion = 4;
  upgradePoolSwaps(tx, raw);
  assert.deepEqual(tx.events.map((e) => e.id).sort(), ids);
  assert.equal(tx.events.find((e) => e.kind === 'unwrap')?.path, '3.12');
  assert.ok(marketRoutes(tx)[0].legs.every((l) => l.receipts.length));
});

test('Shared WSOL reserves pay the final wallet directly. A temporary WSOL source can fund native SOL.', () => {
  const [r] = marketRoutes(decode(cases[5]));
  assert.deepEqual(
    r.receipts.map((e) => [e.kind, e.amount]),
    [['unwrap', '437103201']],
  );
  assert.equal(r.receipts[0].target, r.router?.accounts.destinationTokenAccount);
  const [buy] = marketRoutes(decode(cases[6]));
  assert.deepEqual(
    buy.inputs.map((e) => [e.kind, e.amount]),
    [['unwrap', '528923']],
  );
});

test('Verified RFQ and staking settlements have receipts and no invented trading pool', () => {
  for (const [i, kind] of [
    [7, 'rfq'],
    [8, 'stake-deposit'],
  ] as const) {
    const tx = decode(cases[i]),
      [route] = marketRoutes(tx);
    assert.deepEqual(nonPoolReasons(tx.actions), []);
    assert.deepEqual(route.warnings, []);
    assert.ok(route.receipts.length);
    assert.equal(route.legs[0].action.poolSwap.pool, null);
    assert.equal(route.legs[0].action.poolSwap.settlement?.kind, kind);
  }
});

test('A stage bookmark cannot select a hidden transaction or leak into another investigation', () => {
  const tx = decode(cases[0]),
    leg = marketRoutes(tx)[0].legs[1];
  const s = {
    id: 'here',
    view: {},
    transactions: [tx, decode(cases[1])],
    coverage: [],
  } as unknown as Snapshot;
  const mark = { caseId: s.id, signature: tx.signature, output: leg.output.id };
  assert.equal(savedExecution(s, mark)?.id, leg.action.id);
  assert.equal(savedExecution(s, { ...mark, caseId: 'other' }), undefined);
  s.view.hiddenTransactions = [tx.signature];
  assert.equal(savedExecution(s, mark), undefined);
});

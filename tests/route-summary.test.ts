import test from 'node:test';
import assert from 'node:assert/strict';
import { SOL, type NormalizedTransaction, type Event } from '../packages/core/types.js';
import { isQuietRoute, routeExecutionKeys, summarizeRoute } from '../apps/web/src/route-summary.js';

function transfer(id: string, signature = id): Event {
  return {
    id,
    signature,
    slot: 1,
    transactionIndex: null,
    time: 1,
    ordinal: 0,
    path: '0',
    kind: 'transfer',
    source: 'wallet',
    target: 'vault',
    asset: SOL,
    amount: '250000000',
    program: SOL.program,
    evidence: 'instruction',
  };
}
function swap(signature: string, pool: string, quoteAmount = '35'): NormalizedTransaction {
  const actionId = signature + ':swap';
  const input = { ...transfer(signature + ':in', signature), actionId };
  const output = {
    ...transfer(signature + ':out', signature),
    actionId,
    source: 'vault2',
    target: 'wallet2',
    amount: quoteAmount,
    asset: { ...SOL, id: 'quote', mint: 'quote' },
  };
  return {
    signature,
    slot: 1,
    index: 0,
    time: 1,
    version: 0,
    failed: false,
    fee: '0',
    priorityFee: null,
    computeUnits: null,
    events: [input, output],
    balances: [],
    warnings: [],
    hash: '',
    fetchedAt: '',
    source: '',
    actions: [
      {
        id: actionId,
        signature,
        path: '0',
        protocol: 'DEX',
        program: 'amm',
        kind: 'swap',
        instruction: 'swap',
        accounts: { pool },
        args: {},
        eventIds: [input.id, output.id],
        source: 'IDL',
        swap: { input: [input.id], output: [output.id], owner: 'wallet' },
      },
    ],
  };
}
test('quiet captions use the entire priced route and preserve large or unpriced charges', () => {
  const e = transfer('fee');
  const quote = {
    mint: 'SOL',
    price: 100,
    requestedAt: 1,
    observedAt: 1,
    source: 'test',
    status: 'available' as const,
  };
  const priced = { prices: [quote] },
    unpriced = { prices: [] };
  const fee: Event = { ...e, kind: 'fee', amount: '2500' };
  const tip: Event = { ...e, kind: 'tip', amount: '1000000' };
  assert.ok(isQuietRoute(unpriced, [fee, fee]));
  assert.equal(isQuietRoute(unpriced, [fee, fee, fee]), false);
  assert.equal(isQuietRoute(unpriced, [{ ...fee, kind: 'transfer' }]), false);
  assert.equal(isQuietRoute(unpriced, [{ ...fee, asset: { ...SOL, id: 'other' } }]), false);
  assert.equal(isQuietRoute(priced, [fee, { ...fee, time: null }]), false);
  assert.ok(isQuietRoute(priced, [tip, tip, fee]));
  assert.equal(isQuietRoute(priced, Array(10).fill(tip)), false);
  assert.equal(isQuietRoute(priced, [{ ...tip, amount: '100000000000' }]), false);
});
test('same decoded swap can repeat under a new signature, with venue, leg and output amount preserved', () => {
  const swaps = [
    swap('a', 'pool'),
    swap('b', 'pool'),
    swap('c', 'otherPool'),
    swap('d', 'pool', '36'),
  ];
  const summary = summarizeRoute(
    [...swaps.map((t) => t.events[0]), swaps[0].events[1]],
    new Map(),
    routeExecutionKeys(swaps),
  );
  assert.deepEqual(summary.batches, [[0, 1], [2], [3], [4]]);
  assert.equal(summary.count, '5 movements · 4 transactions');
  assert.equal(summary.amounts.length, 2);
});
test('repeats retain each movement and signature; equal symbols or collapsed owners never merge distinct assets or routes', () => {
  const events = Array.from({ length: 2000 }, (_, i) =>
    transfer(String(i), String(Math.floor(i / 2))),
  );
  const summary = summarizeRoute(events, new Map(), new Map());
  assert.ok(summary.identical);
  assert.equal(summary.count, '2000 matching movements · 1000 transactions');
  assert.deepEqual(summary.amounts, ['500 SOL']);
  assert.deepEqual(
    summary.batches[0].map((i) => events[i].id),
    events.map((e) => e.id),
  );
  const first = events[0];
  const mixed = summarizeRoute(
    [
      first,
      { ...first, source: 'other', sourceOwner: 'wallet' },
      { ...first, asset: { ...SOL, mint: 'alias', id: 'alias' } },
      { ...first, kind: 'fee' },
      { ...first, actionId: 'unknown:a' },
      { ...first, actionId: 'unknown:b' },
    ],
    new Map(),
    new Map(),
  );
  assert.equal(mixed.batches.length, 6);
  assert.equal(mixed.amounts.length, 2);
});

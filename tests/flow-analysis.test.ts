import test from 'node:test';
import assert from 'node:assert/strict';
import { SOL, defaults, type Event, type Snapshot } from '../packages/core/types.js';
import { commonRecipients, returnRoutes, screenEvents } from '../packages/core/flow-analysis.js';

function move(id: string, source: string, target: string, amount: string, slot: number): Event {
  return {
    id,
    source,
    target,
    amount,
    slot,
    time: slot,
    ordinal: 1,
    signature: id,
    transactionIndex: null,
    kind: 'transfer',
    asset: SOL,
    path: '0',
    evidence: id,
    program: SOL.program,
  };
}
test('rolling minimum keeps individual legs only for qualifying directed pair, asset and time window', () => {
  const a = move('a', 'A', 'B', '4503599627370496', 1),
    b = { ...a, id: 'b', time: 3601 };
  const c = { ...a, id: 'c', time: 7202 },
    reversed = { ...a, id: 'r', source: 'B', target: 'A' };
  const other = { ...a, id: 'o', asset: { ...SOL, id: 'other' } },
    unknown = { ...a, id: 'u', time: null };
  const events = [a, b, c, reversed, other, unknown];
  assert.deepEqual(
    screenEvents(events, { ...defaults, dust: '9007199.254740992', aggregateHours: 1 }).visible.map(
      (e) => e.id,
    ),
    ['a', 'b'],
  );
  assert.equal(
    screenEvents(events, { ...defaults, dust: '9007199.2547409921', aggregateHours: 1 }).visible
      .length,
    0,
  );
});
test('returns require a time-ordered, same-asset path and preserve both branches', () => {
  const moves = [
    move('a', 'A', 'B', '7', 1),
    move('b', 'A', 'C', '3', 2),
    move('r', 'B', 'A', '6', 3),
    move('s', 'C', 'A', '2', 4),
    move('dust', 'D', 'A', '1', 5),
    move('x', 'A', 'E', '1', 6),
    move('ambiguous', 'E', 'A', '1', 6),
  ];
  const s = { labels: [] } as unknown as Snapshot;
  assert.deepEqual(
    returnRoutes(s, moves, 'A').events.map((e) => e.id),
    ['a', 'b', 'r', 's'],
  );
});
test('two receipt anchors can converge immediately; a shared exchange cannot connect unrelated withdrawals', () => {
  const events = [
    move('a', 'A', 'X', '1', 1),
    move('b', 'B', 'X', '1', 2),
    move('c', 'X', 'Y', '1', 3),
    move('d', 'Y', 'Z', '1', 4),
  ];
  const s = {
    labels: [{ address: 'Y', category: 'cex' }],
    transactions: events.map((e) => ({
      slot: e.slot,
      index: 1,
      signature: e.signature,
      failed: false,
      events: [e],
    })),
  } as unknown as Snapshot;
  const matches = commonRecipients(s, [
    { address: 'X', anchor: events[0] },
    { address: 'X', anchor: events[1] },
  ]);
  assert.deepEqual(
    matches.map((m) => m.address),
    ['X', 'Y'],
  );
  assert.deepEqual(
    matches[0].paths.map((p) => p.map((e) => e.id)),
    [['a'], ['b']],
  );
});

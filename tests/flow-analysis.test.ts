import test from 'node:test';
import assert from 'node:assert/strict';
import { SOL, defaults, type Event, type Snapshot } from '../packages/core/types.js';
import { commonRecipients, returnRoutes, screenEvents } from '../packages/core/flow-analysis.js';
import { caseOpening } from '../packages/core/case-opening.js';
import { mapSignificance, rankTransfers } from '../packages/core/map-significance.js';
import { allowedOnMap, restorePatch, revealPatch } from '../apps/web/src/map-visibility.js';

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
test('explicit hides survive pinned paths, owner aliases and new transfers until restored', () => {
  const e = { ...move('tx', 'ata', 'recipient', '42', 1), sourceOwner: 'owner' };
  const view = {
    ...defaults,
    positions: { owner: { x: 120, y: 60 } },
    hidden: ['owner', 'other'],
    hiddenTransactions: ['different'],
    focusEvents: [e.id],
  };
  assert.equal(allowedOnMap(view)(e), false);
  assert.equal(allowedOnMap(view)({ ...e, id: 'later', signature: 'new' }), false);
  assert.equal(allowedOnMap({ ...view, hidden: ['ata'] })(e), false);
  const restored = { ...view, ...restorePatch(view, { kind: 'account', id: 'owner' }) };
  assert.equal(allowedOnMap(restored)(e), true);
  assert.deepEqual(restored.hidden, ['other']);
  assert.deepEqual(restored.positions, view.positions);
  assert.equal(allowedOnMap(restored)({ ...e, signature: 'different' }), false);
  assert.deepEqual(restorePatch(view), { hidden: [], hiddenTransactions: [] });
  assert.deepEqual(revealPatch({ ...view, hiddenTransactions: ['tx', 'different'] }, [e]), {
    hidden: ['other'],
    hiddenTransactions: ['different'],
  });
});

test('opening a long saved path keeps both ends, hides excluded evidence and preserves unpriced selected payouts', () => {
  const events = Array.from({ length: 20 }, (_, i) =>
    move('t' + i, 'wallet', 'recipient' + i, '10', i),
  );
  const saved = {
    id: 'test',
    revision: 1,
    title: 'Case',
    rootEventId: null,
    view: {
      ...defaults,
      walletAddress: 'wallet',
      minimumUsd: 1,
      hidden: ['recipient2'],
      hiddenTransactions: ['t3'],
      connectionPath: events.map((e) => e.id),
    },
    coverage: [],
    labels: [],
    prices: [],
    transactions: [...events]
      .reverse()
      .map((e) => ({ signature: e.signature, failed: false, events: [e] })),
  };
  const preview = caseOpening(saved);
  assert.equal(preview.scopeCount, 20);
  assert.deepEqual(
    preview.movements.map((e) => e.id),
    ['t0', 't1', 't4', 't5', 't14', 't15', 't16', 't17', 't18', 't19'],
  );
  assert.equal(
    caseOpening({ ...saved, view: { ...saved.view, asset: 'other mint' } }).movements.length,
    0,
  );
  assert.equal(
    caseOpening({ ...saved, view: { ...saved.view, connectionPath: [] } }).movements.length,
    0,
  );
});
test('opening keeps explicitly added evidence alongside the focus and respects subsequent hides', () => {
  const events = [move('start', 'A', 'B', '100', 1), move('extra', 'B', 'C', '1', 2)];
  const s = {
    id: 'test',
    revision: 1,
    title: 'Case',
    rootEventId: 'start',
    view: { ...defaults, focusEvents: ['start'], pinnedEvents: ['extra'], dust: '5' },
    coverage: [],
    labels: [],
    prices: [],
    transactions: events.map((e) => ({ signature: e.signature, failed: false, events: [e] })),
  };
  assert.deepEqual(
    caseOpening(s).movements.map((e) => e.id),
    ['start', 'extra'],
  );
  assert.deepEqual(
    caseOpening({ ...s, view: { ...s.view, hidden: ['C'] } }).movements.map((e) => e.id),
    ['start'],
  );
});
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
test('map highlights preserve evidence type, return order, notes and token units', () => {
  const outgoing = move('p', 'A', 'B', '100000000000', 1);
  const back = move('r', 'B', 'A', '2000000000', 3);
  const before = move('earlier', 'B', 'A', '1000000000', 0);
  const other = {
    ...move('other', 'A', 'Z', '999999999999999999999', 2),
    asset: { ...SOL, id: 'other', mint: 'other' },
  };
  const burn = { ...move('burn', 'B', 'B', '10000000000', 4), kind: 'burn' as const };
  const fee = { ...move('fee', 'A', 'network', '9999999999999999', 4), kind: 'fee' as const };
  const hidden = move('hidden', 'A', 'C', '9999999999999999', 5);
  const events = [before, outgoing, other, back, burn, fee, hidden];
  const s = {
    view: { ...defaults, walletAddress: 'A', hiddenTransactions: ['hidden'] },
    labels: [],
    prices: [
      {
        mint: 'SOL',
        status: 'available',
        price: 100,
        observedAt: 1,
        requestedAt: 1,
        source: 'fixture',
      },
    ],
    comments: [{ eventId: 'r', text: 'Receipt' }],
    transactions: events.map((e) => ({ signature: e.signature, failed: false, events: [e] })),
  } as unknown as Snapshot;
  const result = mapSignificance(s, events);
  assert.deepEqual([...result.large.keys()], ['p']);
  assert.deepEqual([...result.returns.keys()], ['r']);
  assert.deepEqual([...result.noted.keys()], ['r']);
  assert.ok(result.visible.includes(burn));
  assert.ok(
    !result.moves.includes(burn) && !result.moves.includes(fee) && !result.visible.includes(hidden),
  );
  assert.deepEqual(
    rankTransfers(s, [other, outgoing]).map((r) => [r.event.id, r.basis, r.usd]),
    [
      ['p', 'usd', 10000],
      ['other', 'asset', null],
    ],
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

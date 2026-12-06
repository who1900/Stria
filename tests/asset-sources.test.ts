import {
  advanceReverse,
  beginReverse,
  resumeOlder,
  boundary,
} from '../packages/core/reverse-trace.js';
import { defaults, type Snapshot } from '../packages/core/types.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { earliestFunding } from '../apps/api/earliest-funding.js';
import { priorCredits, openingBalance } from '../packages/core/asset-sources.js';
import { SOL, WSOL, type Event, type NormalizedTransaction } from '../packages/core/types.js';

const token = { ...SOL, id: 'usd', mint: 'usd', symbol: 'USD', decimals: 6 };
const anchor: Event = {
  id: 'payment',
  signature: 'send',
  slot: 200,
  time: 12,
  transactionIndex: 5,
  ordinal: 4,
  path: '2',
  kind: 'transfer',
  source: 'ata',
  sourceOwner: 'wallet',
  target: 'recipient',
  asset: token,
  amount: '100',
  program: 'token',
  evidence: 'test',
};
const credit = (id: string, changes: Partial<Event> = {}): Event => ({
  ...anchor,
  id,
  source: 'sender',
  sourceOwner: 'owner',
  target: 'ata',
  targetOwner: 'wallet',
  signature: id,
  slot: 199,
  ...changes,
});
function tx(event: Event, failed = false): NormalizedTransaction {
  return {
    signature: event.signature,
    slot: event.slot,
    index: event.transactionIndex,
    time: event.time,
    version: 0,
    failed,
    fee: '0',
    priorityFee: null,
    computeUnits: null,
    events: [event],
    balances: [],
    actions: [],
    warnings: [],
    source: 'test',
    fetchedAt: '',
    hash: '',
  };
}
test('source search matches exact account and mint and proves ordering by slot, index and ordinal', () => {
  const same = { slot: 200, signature: 'send' };
  const entries = [
    credit('valid'),
    credit('other-ata', { target: 'sibling' }),
    credit('spoof', { asset: { ...token, mint: 'other' } }),
    credit('self', { source: 'ata' }),
    credit('zero', { amount: '0' }),
    credit('future', { slot: 201 }),
    credit('before', { ...same, ordinal: 3 }),
    credit('after', { ...same, ordinal: 5 }),
    credit('earlier', { slot: 200, transactionIndex: 4 }),
    credit('later', { slot: 200, transactionIndex: 6 }),
    credit('unknown', { slot: 200, transactionIndex: null }),
    credit('residual', { kind: 'adjustment' }),
  ].map((e) => tx(e));
  const result = priorCredits(anchor, [...entries, tx(credit('failed'), true)]);
  assert.deepEqual(
    result.credits.map((e) => e.id),
    ['before', 'earlier', 'valid'],
  );
  assert.equal(result.unordered, 1);
  assert.deepEqual(
    priorCredits({ ...anchor, transactionIndex: null }, entries).credits.map((e) => e.id),
    ['before', 'valid'],
  );
});
test('unwrap credits SOL, wrap credits WSOL, and the native opening balance excludes wrapped principal', () => {
  const wsol = { ...SOL, mint: WSOL, id: WSOL };
  const wrap = credit('wrap', { source: 'ata', kind: 'wrap', asset: wsol });
  const unwrap = credit('unwrap', { kind: 'unwrap', asset: wsol });
  const movements = [tx(wrap), tx(unwrap)];
  assert.deepEqual(priorCredits({ ...anchor, asset: SOL }, movements).credits, [unwrap]);
  assert.deepEqual(priorCredits({ ...anchor, asset: wsol }, movements).credits, [wrap]);
  const t = tx(anchor);
  assert.equal(openingBalance(t, anchor), null);
  t.balances = [
    { account: 'ata', asset: SOL, pre: '9007199254740999', post: '0' },
    { account: 'ata', asset: wsol, pre: '1', post: '0' },
  ];
  assert.equal(openingBalance(t, wrap), '9007199254740998');
  assert.equal(openingBalance(t, unwrap), null);
});
test('the SOL search resumes after 300 records without rescanning or counting failed/self/token activity', async () => {
  const pages: (string | undefined)[] = [];
  const incoming = tx(credit('fund', { asset: SOL }));
  const load = async (cursor?: string) => {
    pages.push(cursor);
    if (cursor === '3') return { data: [incoming] };
    const data = [
      tx(credit('bad', { asset: SOL }), true),
      tx(credit('self', { asset: SOL, source: 'ata' })),
      ...Array(98).fill(tx(credit('token'))),
    ];
    return { data, paginationToken: String(Number(cursor ?? 0) + 1) };
  };
  const decode = (raw: unknown) => raw as NormalizedTransaction;
  const partial = await earliestFunding('ata', undefined, load, decode);
  assert.equal(partial.complete, false);
  assert.equal(partial.scanned, 300);
  const done = await earliestFunding('ata', partial, load, decode);
  assert.equal(done.complete, true);
  assert.equal(done.cursor, undefined);
  assert.equal(done.scanned, 301);
  assert.equal(done.event?.id, 'fund');
  assert.deepEqual(pages, [undefined, '1', '2', '3']);
  await assert.rejects(
    earliestFunding('ata', partial, async () => ({ data: [], paginationToken: '3' }), decode),
    /cursor/,
  );
});

test('reverse traversal follows distinct earlier senders, respects hidden evidence and depth, and reuses loaded transfers', () => {
  const a = credit('a', { source: 'one', sourceOwner: 'A', amount: '3000000' });
  const b = credit('b', { source: 'two', sourceOwner: 'B', amount: '2000000' });
  const s = {
    transactions: [tx(anchor), tx(a)],
    view: { ...defaults, hidden: ['X'] },
    labels: [],
  } as unknown as Snapshot;
  const run = beginReverse({
    start: anchor.id,
    depth: 2,
    width: 2,
    order: 'largest',
    minimum: '1',
  });
  const first = advanceReverse(
    s,
    run,
    anchor,
    [
      tx(b),
      tx(credit('hidden', { sourceOwner: 'X', amount: '9000000' })),
      tx(credit('same', { sourceOwner: 'A', amount: '2500000' })),
    ],
    'more',
  );
  assert.deepEqual(first.chosen, [a, b]);
  assert.deepEqual(
    first.added.map((t) => t.signature),
    ['b'],
  );
  assert.deepEqual(
    first.run.pending.map((t) => t.id),
    ['a', 'b'],
  );
  const prior = credit('prior', { slot: 198, target: 'one', amount: '1000000' });
  const second = advanceReverse(s, first.run, a, [
    tx(prior),
    tx(credit('dust', { slot: 197, target: 'one', amount: '999999' })),
  ]);
  assert.deepEqual(second.chosen, [prior]);
  assert.deepEqual(
    second.run.pending.map((t) => t.id),
    ['b'],
  );
  const more = resumeOlder(second.run, 0);
  assert.equal(more.pending[0].cursor, 'more');
  assert.deepEqual(advanceReverse(s, more, anchor, []).chosen, []);
  assert.equal(
    boundary(
      {
        ...s,
        labels: [
          { address: 'A', label: 'Exchange', category: 'cex', source: 'test', updatedAt: '' },
        ],
      },
      tx(a),
      a,
    ),
    'Service boundary · Exchange',
  );
});
test('empty pages checkpoint the same branch and never manufacture complete coverage', () => {
  const s = { transactions: [tx(anchor)], view: defaults, coverage: [] } as unknown as Snapshot;
  const run = beginReverse({ start: anchor.id, depth: 3, width: 1, order: 'recent' });
  const next = advanceReverse(s, run, anchor, [], 'cursor');
  assert.equal(next.run.pending[0].level, 1);
  assert.equal(next.run.steps.length, 0);
  assert.throws(() => advanceReverse(s, next.run, anchor, [], 'cursor'));
  assert.deepEqual(s.coverage, []);
});

test('an observed empty account breaks a reverse path, even across missing history', () => {
  const empty = tx(credit('empty', { slot: 198 }));
  empty.balances = [{ account: anchor.source, asset: anchor.asset, pre: '500', post: '0' }];
  const s = { transactions: [tx(anchor), empty], view: defaults } as unknown as Snapshot;
  const run = beginReverse({ start: anchor.id, depth: 3, width: 2, order: 'largest' });
  const recent = credit('recent', { slot: 199 });
  const result = advanceReverse(s, run, anchor, [
    tx(credit('old', { slot: 197, amount: '9999' })),
    tx(recent),
  ]);
  assert.deepEqual(result.chosen, [recent]);
  assert.match(result.run.steps[0].reason, /zero balance/);
});
import { contributions, deliver, models } from '../packages/core/reverse-amounts.js';
import { extendLedgers } from '../apps/api/reverse-amounts.js';
test('reverse contributions split mixed lots at each spend, including intervening credits', () => {
  assert.deepEqual(
    models.map((m) => deliver(20n, 50n, 25n, [30n, -40n], 20n, m)),
    [10n, 10n, 5n],
  );
  assert.deepEqual(
    models.map((m) => deliver(50n, 30n, 30n, [20n], 40n, m)),
    [20n, 0n, 12n],
  );
  assert.equal(deliver(0n, 2n, 1n, [-3n], 1n, 'FIFO'), null);
});
test('source estimates resume across pages, reconcile endpoints and propagate to the target', async () => {
  const mid = credit('mid', { amount: '200', sourceOwner: 'middle' });
  const early = credit('early', { slot: 198, target: mid.source, source: 'other', amount: '100' });
  const transactions = [anchor, mid, early].map((e) => tx(e));
  const bal = (account: string, pre: string, post: string) => ({
    account,
    pre,
    post,
    asset: token,
  });
  transactions[0].balances = [bal('ata', '400', '300')];
  transactions[1].balances = [bal('ata', '200', '400'), bal('sender', '400', '200')];
  transactions[2].balances = [bal('sender', '300', '400')];
  const reverseTrace = beginReverse({ start: anchor.id, depth: 2, width: 1, order: 'recent' });
  reverseTrace.steps = [anchor, mid].map((e, i) => ({
    id: e.id,
    level: i + 1,
    credits: [[mid, early][i].id],
    reason: '',
  }));
  const s = { transactions, view: { ...defaults, reverseTrace } } as Snapshot;
  const row = (e: Event) => ({
    signature: e.signature,
    slot: e.slot,
    transactionIdx: 1,
    instructionIdx: 0,
    type: 'transfer',
    mint: token.mint,
    amount: e.amount,
    fromTokenAccount: e.source,
    toTokenAccount: e.target,
  });
  const pages = [anchor, mid, mid, early];
  const provider = {
    rpc: async () => ({
      data: [row(pages.shift()!)],
      paginationToken: pages.length >= 2 ? 'more' : null,
    }),
  };
  await extendLedgers(s, provider, 2);
  assert.match(contributions(s).get(mid.id)!, /\?/);
  await extendLedgers(s, provider, 2);
  assert.equal(contributions(s).get(mid.id), 'LIFO 0.0001 · FIFO 0 · Haircut 0.00005');
  assert.equal(contributions(s).get(early.id), 'LIFO 0.00005 · FIFO 0 · Haircut 0.000012');
  const old = credit('older', { slot: 190 });
  transactions.push(tx(old));
  reverseTrace.steps[0].credits.push(old.id);
  s.view.reverseLedgers![0].done = false;
  assert.equal(contributions(s).get(old.id), 'LIFO 0* · FIFO ≤0.0001 · Haircut ≤0.000025');
  reverseTrace.steps[0].credits.pop();
  delete s.view.reverseLedgers;
  transactions[1].balances[0] = bal('ata', '201', '401');
  pages.push(anchor, mid, mid, early);
  await extendLedgers(s, provider, 4);
  assert.match(contributions(s).get(early.id)!, /\?/);
});

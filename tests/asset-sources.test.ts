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

import { appendAccount, throughAccount } from '../packages/core/account-replay.js';
import type { Ledger } from '../packages/core/reverse-amounts.js';
import { calculate } from '../packages/core/trace.js';
const native = (
  id: string,
  kind: Event['kind'],
  source: string,
  target: string,
  n: number,
  ordinal: number,
): Event => ({ ...anchor, id, kind, source, target, amount: String(n), ordinal, asset: SOL });
const wrapped = { ...SOL, id: 'w', mint: WSOL, symbol: 'WSOL' };
const emptyLedger = (id: string): Ledger => ({
  id,
  account: { openings: {}, details: [] },
  hits: [],
  changes: [],
  pages: 1,
  done: true,
});
test('wrapped principal excludes the locked reserve in both directions for every model', () => {
  const rent = native('reserve', 'rent', 'owner', 'ata', 3, 0),
    fund = native('fund', 'transfer', 'owner', 'ata', 10, 1),
    wrap = { ...native('wrap', 'wrap', 'ata', 'ata', 10, 2), asset: wrapped };
  const t = tx(rent);
  t.events = [rent, fund, wrap];
  t.balances = [
    { account: 'ata', asset: SOL, pre: '0', post: '13' },
    { account: 'ata', asset: wrapped, pre: '0', post: '10' },
  ];
  const l = emptyLedger(wrap.id);
  appendAccount(l, wrap, new Set([rent.id, fund.id]), t);
  for (const model of models) {
    for (const seed of [rent, fund]) {
      const expected = seed === rent ? 0n : 10n;
      assert.equal(throughAccount(l, seed, BigInt(seed.amount), model), expected);
      const result = calculate({
        transactions: [t],
        model: model === 'Haircut' ? 'HAIRCUT' : model,
        rootEventId: seed.id,
        rootAmount: seed.amount,
        coverage: [],
        days: 1,
      });
      assert.equal(result.allocations[wrap.id].amount, String(expected));
    }
  }
});
test('failed fee spends funds, returned reserve restores the tagged amount, unwrap adds only principal', () => {
  const seed = native('seed', 'transfer', 'a', 'wallet', 100, 0),
    fee = native('fee', 'fee', 'wallet', 'network', 10, 0),
    rent = native('r', 'rent', 'wallet', 'ata', 20, 0),
    close = native('c', 'close', 'ata', 'wallet', 20, 1),
    unwrap = { ...native('u', 'unwrap', 'ata', 'wallet', 50, 2), asset: wrapped },
    pay = native('p', 'transfer', 'wallet', 'b', 140, 3);
  const l = emptyLedger(pay.id);
  for (const [slot, events, pre, post, failed] of [
    [3, [rent, close, unwrap, pay], '90', '0', false],
    [2, [fee], '100', '90', true],
    [1, [seed], '0', '100', false],
  ] as const) {
    const t = tx(events[0], failed);
    t.slot = slot;
    t.events = [...events];
    t.balances = [{ account: 'wallet', asset: SOL, pre, post }];
    appendAccount(l, pay, new Set([seed.id, unwrap.id]), t);
  }
  for (const model of models) {
    assert.equal(throughAccount(l, seed, 100n, model), 90n);
    assert.equal(throughAccount(l, unwrap, 50n, model), 50n);
  }
  assert.ok(l.account!.details.some((x) => x.failed && x.kind === 'fee'));
  const wrong = tx(seed);
  wrong.slot = 0;
  wrong.balances = [{ account: 'wallet', asset: SOL, pre: '0', post: '99' }];
  assert.throws(() => appendAccount(l, pay, new Set(), wrong), /reconcile/);
});
test('decoded swap scales the input into target units and never walks pool inventory', async () => {
  const input = credit('input', {
      signature: anchor.signature,
      slot: anchor.slot,
      ordinal: 1,
      asset: wrapped,
      amount: '3000000000',
    }),
    output = { ...anchor, asset: token };
  const t = tx(output);
  t.events = [input, output];
  t.actions = [
    {
      id: 'dex',
      signature: t.signature,
      path: '1',
      protocol: 'Dex',
      program: 'dex',
      kind: 'swap',
      instruction: 'swap',
      accounts: {},
      args: {},
      eventIds: [input.id, output.id],
      source: 'test',
      swap: { input: [input.id], output: [output.id], owner: 'wallet' },
    },
  ];
  const s = { transactions: [t], view: { ...defaults } } as Snapshot;
  const run = beginReverse({ start: output.id, depth: 2, width: 1, order: 'recent' });
  const result = advanceReverse(s, run, output, [], undefined, boundary(s, t, output));
  assert.deepEqual(result.chosen, [input]);
  s.view.reverseTrace = result.run;
  await extendLedgers(s, {
    rpc: async () => {
      throw Error('Unexpected pool request');
    },
  });
  assert.equal(contributions(s).get(input.id), 'LIFO 0.0001 · FIFO 0.0001 · Haircut 0.0001');
});

test('a later close restores tagged reserve only after checking the intervening account history', async () => {
  const seed = native('seed', 'transfer', 'a', 'wallet', 100, 0),
    rent = native('rent', 'rent', 'wallet', 'ata', 20, 0),
    close = native('close', 'close', 'ata', 'wallet', 20, 0),
    pay = native('pay', 'transfer', 'wallet', 'b', 100, 0);
  const transactions = [seed, rent, close, pay].map((e, i) => {
    e.slot = i + 1;
    e.signature = e.id;
    const t = tx(e);
    const amounts = ['0', '100', '80', '100', '0'];
    t.balances = [{ account: 'wallet', asset: SOL, pre: amounts[i], post: amounts[i + 1] }];
    if (i === 1 || i === 2)
      t.balances.push({
        account: 'ata',
        asset: SOL,
        pre: i === 1 ? '0' : '20',
        post: i === 1 ? '20' : '0',
      });
    return t;
  });
  const run = beginReverse({ start: pay.id, depth: 1, width: 1, order: 'recent' });
  run.steps = [{ id: pay.id, credits: [seed.id], level: 1, reason: '' }];
  const s = { transactions, view: { ...defaults, reverseTrace: run } } as Snapshot;
  for (const complete of [false, true]) {
    delete s.view.reverseLedgers;
    await extendLedgers(s, {
      rpc: async () => {},
      history: async (address) => ({
        transactions: (address === 'ata' ? transactions.slice(1, 3) : transactions)
          .slice()
          .reverse(),
        coverage: {
          address,
          fromSlot: 1,
          toSlot: 4,
          provider: 'rpc',
          status: address === 'ata' && !complete ? 'partial' : 'complete',
          reason: 'test',
          transactions: 4,
        },
      }),
    });
    const label = contributions(s).get(seed.id)!;
    assert.equal(
      label,
      complete
        ? 'LIFO 0.0000001 · FIFO 0.0000001 · Haircut 0.0000001'
        : 'LIFO ? · FIFO ? · Haircut ?',
    );
  }
});

import { sourceBalance } from '../packages/core/reverse-amounts.js';
import { supplement } from '../packages/core/reverse-trace.js';
test('payment balance pools receipts once across nested paths, repeated senders and rounding', async () => {
  const a = native('a', 'transfer', 'same', 'wallet', 3, 0),
    b = native('b', 'transfer', 'same', 'wallet', 2, 1),
    fee = native('cost', 'fee', 'wallet', 'network', 1, 2),
    pay = native('target', 'transfer', 'wallet', 'out', 4, 3);
  const t = tx(pay);
  t.events = [a, b, fee, pay];
  t.balances = [{ account: 'wallet', asset: SOL, pre: '0', post: '0' }];
  const run = beginReverse({ start: pay.id, depth: 2, width: 1, order: 'largest', minimum: '1' });
  run.steps = [
    { id: pay.id, level: 1, credits: [a.id], reason: '' },
    { id: a.id, level: 2, credits: ['upstream'], reason: '' },
  ];
  const s = { transactions: [t], view: { ...defaults, reverseTrace: run } } as Snapshot;
  const provider = {
    rpc: async () => {
      throw Error('unexpected RPC');
    },
  };
  await extendLedgers(s, provider);
  assert.deepEqual(
    sourceBalance(s)?.rows.map((x) => x.remaining),
    [1n, 2n, 1n],
  );
  supplement(s, pay, [t]);
  await extendLedgers(s, provider);
  const result = sourceBalance(s)!;
  assert.equal(result.count, 2);
  assert.deepEqual(
    result.rows.map((x) => x.explained),
    [4n, 4n, 4n],
  );
  assert.deepEqual(
    result.rows.map((x) => x.main),
    [1n, 2n, 1n],
  );
  assert.equal(result.rows[2].remaining, 0n);
  supplement(s, pay, [t]);
  assert.equal(sourceBalance(s)?.count, 2);
  s.view.reverseLedgers!.find((l) => l.id === pay.id)!.error = 'gap';
  assert.equal(sourceBalance(s)?.rows[0].remaining, null);
});
test('supplement respects hidden receipts, ignores paired reserve returns and keeps paging past unrelated saved zeros', () => {
  const pay = native('p', 'transfer', 'wallet', 'out', 5, 5),
    r = native('r', 'rent', 'wallet', 'ata', 2, 1),
    c = native('c', 'close', 'ata', 'wallet', 2, 2),
    hidden = native('h', 'transfer', 'hidden', 'wallet', 2, 3);
  const t = tx(pay);
  t.events = [r, c, hidden, pay];
  t.balances = [{ account: 'wallet', asset: SOL, pre: '3', post: '0' }];
  const old = tx({ ...pay, signature: 'old', slot: 1 });
  old.balances = [{ account: 'wallet', asset: SOL, pre: '0', post: '1' }];
  const run = beginReverse({ start: pay.id, depth: 1, width: 1, order: 'recent' });
  const s = {
    transactions: [old, t],
    view: { ...defaults, hidden: ['hidden'], reverseTrace: run },
  } as Snapshot;
  supplement(s, pay, [t], 'next');
  assert.equal(run.receiptScan?.cursor, 'next');
  assert.equal(run.steps.length, 0);
});

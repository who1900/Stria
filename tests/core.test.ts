import { historyCandidates } from '../apps/api/connection-history.js';
import { findConnections } from '../packages/core/connections.js';
import {
  contributionStatus,
  ledgerForPath,
  pathAttribution,
  resolveConnectionPath,
  sourceAttribution,
} from '../packages/core/path-attribution.js';
import {
  directIncident,
  incidentAddress,
  incidentAllocations,
} from '../packages/core/incidents.js';
import { fundOutcome } from '../packages/core/outcome.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bs58 from 'bs58';
import { calculate } from '../packages/core/trace.js';
import { normalize } from '../packages/core/normalize.js';
import { evidenceHash } from '../packages/core/evidence.js';
import {
  SOL,
  WSOL,
  TOKEN22,
  defaults,
  parseAmount,
  formatAmount,
  type Snapshot,
  type Event,
  type NormalizedTransaction,
  type Model,
} from '../packages/core/types.js';
const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
test('Evidence hash survives JSONB property reordering and detects value changes', () => {
  assert.equal(
    evidenceHash({ b: 2, a: { y: 1, x: 0 } }),
    evidenceHash({ a: { x: 0, y: 1 }, b: 2 }),
  );
  assert.notEqual(evidenceHash({ a: '9007199254740993' }), evidenceHash({ a: '9007199254740994' }));
});
const fixture = (name: string) => JSON.parse(readFileSync(`tests/fixtures/${name}.json`, 'utf8'));
test('Sub-display-unit transfers stay distinguishable from zero', () => {
  assert.equal(formatAmount('1', 9, 4), '0.000000001');
  assert.equal(formatAmount('0', 9, 4), '0');
});
test('Live Token-2022 checked transfer accepts RPC feeAmount token object', () => {
  const transaction = normalize(fixture('token2022-fee'), registry.programs, registry.tips);
  const transfer = transaction.events.find(
    (e) => e.asset.mint === 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
  );
  assert.equal(transfer?.kind, 'transfer');
  assert.equal(transfer?.amount, '224312');
  assert.equal(transfer?.asset.decimals, 8);
});
function event(id: string, source: string, target: string, amount: string, slot = 1): Event {
  return {
    id,
    signature: 'tx' + slot,
    slot,
    transactionIndex: 0,
    time: slot,
    ordinal: 0,
    path: '0',
    kind: 'transfer',
    source,
    target,
    amount,
    asset: SOL,
    program: SOL.program,
    evidence: 'synthetic',
  };
}
function tx(
  events: Event[],
  balances: NormalizedTransaction['balances'] = [],
): NormalizedTransaction {
  return {
    signature: events[0].signature,
    slot: events[0].slot,
    index: 0,
    time: events[0].time,
    version: 0,
    failed: false,
    fee: '0',
    priorityFee: '0',
    computeUnits: null,
    events,
    balances,
    actions: [],
    warnings: [],
    source: 'synthetic',
    fetchedAt: '',
    hash: '',
  };
}
function snapshot(transactions: NormalizedTransaction[], model: Model = 'LIFO'): Snapshot {
  return {
    schemaVersion: 1,
    id: 'unit',
    revision: 1,
    title: 'unit',
    createdAt: '',
    network: 'mainnet-beta',
    rootEventId: transactions[0].events[0].id,
    rootAmount: transactions[0].events[0].amount,
    model,
    transactions,
    coverage: ['A', 'B', 'C', 'D'].map((address) => ({
      address,
      fromSlot: 1,
      toSlot: 100,
      status: 'complete',
      reason: 'controlled full journal',
      transactions: 2,
    })),
    labels: [],
    prices: [],
    groups: [],
    comments: [],
    view: defaults,
    cutoffSlot: 100,
    days: 7,
  };
}
const balance = (account: string, pre: string, post: string) => ({
  account,
  asset: SOL,
  pre,
  post,
});
for (const [model, amount] of [
  ['FIFO', '0'],
  ['LIFO', '50'],
  ['HAIRCUT', '26'],
] as const)
  test(`${model}: mixed balance has independently expected allocation`, () => {
    const s = snapshot(
      [
        tx([event('root', 'A', 'B', '50')], [balance('A', '50', '0'), balance('B', '100', '150')]),
        tx([event('out', 'B', 'C', '80', 2)], [balance('B', '150', '70'), balance('C', '0', '80')]),
      ],
      model,
    );
    const r = calculate(s);
    assert.equal(r.allocations.out.amount, amount);
    assert.equal(r.allocations.out.status, 'calculated');
    assert.equal(
      r.balances.reduce((n, b) => n + BigInt(b.tracked), 0n),
      50n,
    );
  });
test('Partial origin stays exact above the JS integer limit; replay is reversible', () => {
  const n = '9007199254740993123',
    s = snapshot([
      tx(
        [event('root', 'A', 'B', n), event('out', 'B', 'C', n)],
        [balance('A', n, '0'), balance('B', '0', '0'), balance('C', '0', n)],
      ),
    ]);
  s.rootAmount = '1234567890123456789';
  assert.equal(calculate(s).allocations.out.amount, s.rootAmount);
  assert.equal(calculate(s, 'root').balances.find((b) => b.account === 'B')?.tracked, s.rootAmount);
  assert.equal(calculate(s).balances.find((b) => b.account === 'C')?.tracked, s.rootAmount);
});
test('No history coverage means uncertain, even if pre balances happen to match', () => {
  const s = snapshot([
    tx([event('root', 'A', 'B', '50')], [balance('A', '50', '0'), balance('B', '0', '50')]),
    tx([event('out', 'B', 'C', '50', 2)], [balance('B', '50', '0'), balance('C', '0', '50')]),
  ]);
  s.coverage = [];
  const allocation = calculate(s).allocations.out;
  assert.equal(allocation.status, 'uncertain');
  assert.match(allocation.reason ?? '', /history for B.*slots 1 and 2/);
});
test('Zero-net round trip, split, merge and cycle preserve tracked mass', () => {
  const es = [
    event('root', 'A', 'B', '100'),
    event('split', 'B', 'C', '35'),
    event('split2', 'B', 'D', '65'),
    event('merge', 'C', 'D', '35'),
    event('cycle', 'D', 'B', '100'),
  ];
  const s = snapshot([
    tx(es, [
      balance('A', '100', '0'),
      balance('B', '0', '100'),
      balance('C', '0', '0'),
      balance('D', '0', '0'),
    ]),
  ]);
  for (const model of ['FIFO', 'LIFO', 'HAIRCUT'] as const) {
    s.model = model;
    const r = calculate(s);
    assert.equal(
      r.balances.reduce((n, b) => n + BigInt(b.tracked), 0n),
      100n,
    );
    assert.equal(r.allocations.cycle.amount, '100');
  }
});
test('Swap ratio follows proven boundary, with no retained attribution in the pool', () => {
  const input = event('root', 'A', 'pool', '50'),
    output = {
      ...event('output', 'vault', 'A', '1000'),
      asset: { ...SOL, id: 'usd', mint: 'USD', decimals: 6, symbol: 'USD' },
    };
  const t = tx(
    [input, output],
    [
      balance('A', '50', '0'),
      balance('pool', '0', '50'),
      { account: 'vault', asset: output.asset, pre: '1000', post: '0' },
      { account: 'A', asset: output.asset, pre: '0', post: '1000' },
    ],
  );
  t.actions = [
    {
      id: 'swap',
      signature: t.signature,
      path: '0',
      protocol: 'test',
      program: 'dex',
      kind: 'swap',
      instruction: 'swap',
      accounts: {},
      args: {},
      eventIds: ['root', 'output'],
      source: 'test',
      swap: { owner: 'A', input: ['root'], output: ['output'] },
    },
  ];
  const s = snapshot([t]);
  s.rootAmount = '25';
  const r = calculate(s);
  assert.equal(r.allocations.root.amount, '25');
  assert.equal(r.allocations.output.amount, '500');
  assert.equal(r.balances.find((b) => b.account === 'pool')?.tracked ?? '0', '0');
});
test('Missing execution metadata and unsafe numeric amounts fail visibly', () => {
  assert.throws(() => normalize({}, [], []), /metadata/);
  const raw = fixture('pump-amm');
  raw.meta.fee = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(() => normalize(raw, registry.programs), /Unsafe/);
});
test('A failed transaction retains its fee and executes no transfers', () => {
  const raw = fixture('pump-amm');
  raw.meta.err = { InstructionError: [1, 'Custom'] };
  const t = normalize(raw, registry.programs);
  assert.equal(t.events.length, 1);
  assert.equal(t.events[0].kind, 'fee');
  assert.equal(t.events[0].amount, String(raw.meta.fee));
});
test('Amounts roundtrip exactly and excessive precision is rejected', () => {
  assert.equal(parseAmount('9007199254.740993123', 9), '9007199254740993123');
  assert.equal(formatAmount('9007199254740993123', 9, 9), '9,007,199,254.740993123');
  assert.throws(() => parseAmount('1.001', 2));
});
for (const name of [
  'raydium-clmm',
  'raydium-cpmm',
  'pump-amm',
  'orca',
  'jupiter',
  'meteora',
  'wormhole',
  'cctp',
  'cctp-v2',
  'mayan-swift-v2',
  'allbridge-core',
])
  test(`Captured mainnet ${name}: exact balance reconciliation`, () => {
    const raw = fixture(name),
      t = normalize(raw, registry.programs, registry.tips);
    assert.equal(t.failed, false);
    assert.equal(
      t.warnings.filter((w) => w.startsWith('Unexplained')).length,
      0,
      t.warnings.join('\n'),
    );
    assert.ok(t.actions.some((a) => a.swap || a.bridge));
    assert.ok(t.events.every((e) => BigInt(e.amount) >= 0n));
  });
test('Token-2022 explicit withheld fee is a separate debit, not a recipient holding', () => {
  const keys = [1, 2, 3].map((n) => bs58.encode(new Uint8Array(32).fill(n))),
    mint = bs58.encode(new Uint8Array(32).fill(4));
  const b = (accountIndex: number, amount: string) => ({
    accountIndex,
    mint,
    owner: keys[0],
    programId: TOKEN22,
    uiTokenAmount: { amount, decimals: 6 },
  });
  const raw = {
    slot: 1,
    version: 0,
    blockTime: 1,
    transaction: {
      signatures: [bs58.encode(new Uint8Array(64).fill(1))],
      message: {
        accountKeys: keys.map((pubkey) => ({ pubkey })),
        instructions: [
          {
            programId: TOKEN22,
            parsed: {
              type: 'transferCheckedWithFee',
              info: {
                source: keys[1],
                destination: keys[2],
                mint,
                tokenAmount: { amount: '100', decimals: 6 },
                feeAmount: '2',
              },
            },
          },
        ],
      },
    },
    meta: {
      fee: 5000,
      err: null,
      preBalances: [10000, 0, 0],
      postBalances: [5000, 0, 0],
      preTokenBalances: [b(1, '1000'), b(2, '0')],
      postTokenBalances: [b(1, '900'), b(2, '98')],
    },
  };
  const t = normalize(raw, []);
  assert.deepEqual(t.warnings, []);
  assert.equal(t.events.find((e) => e.kind === 'transfer')?.amount, '98');
  assert.equal(t.events.find((e) => e.target.startsWith('withheld:'))?.amount, '2');
});
test('Provider instruction metadata is accepted only for byte-identical evidence', () => {
  const raw = fixture('jupiter'),
    parsed = fixture('jupiter-parsed');
  const t = normalize(raw, registry.programs, registry.tips, 'RPC', parsed);
  assert.ok(t.actions.some((a) => a.protocol === 'Jupiter' && a.swap));
  for (const i of parsed.parsed.instructions) i.rawData = 'tampered';
  const bad = normalize(raw, registry.programs, registry.tips, 'RPC', parsed);
  assert.ok(!bad.actions.some((a) => a.protocol === 'Jupiter' && a.swap));
});
test('WSOL principal is converted once and native reserve is not duplicated', () => {
  const w = { ...SOL, id: 'wsol', mint: WSOL, symbol: 'WSOL' },
    root = event('root', 'A', 'wrap', '100'),
    wrap = { ...event('wrap', 'wrap', 'wrap', '100'), kind: 'wrap' as const, asset: w },
    unwrap = { ...event('unwrap', 'wrap', 'B', '100'), kind: 'unwrap' as const, asset: w };
  const s = snapshot([
    tx(
      [root, wrap, unwrap],
      [
        balance('A', '100', '0'),
        balance('wrap', '10', '10'),
        balance('B', '0', '100'),
        { account: 'wrap', asset: w, pre: '0', post: '0' },
      ],
    ),
  ]);
  const r = calculate(s);
  assert.equal(r.balances.find((b) => b.account === 'B' && b.asset.mint === 'SOL')?.tracked, '100');
  assert.equal(
    r.balances.reduce((n, b) => n + BigInt(b.tracked), 0n),
    100n,
  );
});

test('Outcome counts a return once and locates the first model-dependent transfer', () => {
  const s = snapshot([
    tx([event('root', 'A', 'B', '50')], [balance('A', '50', '0'), balance('B', '50', '100')]),
    tx([event('out', 'B', 'C', '50', 2)], [balance('B', '100', '50'), balance('C', '0', '50')]),
    tx([event('return', 'C', 'B', '20', 3)], [balance('C', '50', '30'), balance('B', '50', '70')]),
  ]);
  const r = fundOutcome(s);
  assert.equal(r.firstDifference?.id, 'out');
  assert.deepEqual(r.totals[0].values, { LIFO: 50n, FIFO: 50n, HAIRCUT: 50n });
  assert.deepEqual(r.holdings.find((row) => row.account === 'C')?.values, {
    LIFO: 30n,
    FIFO: 0n,
    HAIRCUT: 15n,
  });
});
test('Outcome separates missing funds at a balance gap from ending balances', () => {
  const s = snapshot([
    tx([event('root', 'A', 'B', '50')], [balance('A', '50', '0'), balance('B', '0', '50')]),
    tx([event('out', 'B', 'C', '5', 2)], [balance('B', '10', '5'), balance('C', '0', '5')]),
  ]);
  const total = fundOutcome(s).totals[0];
  assert.deepEqual(total.missing, { FIFO: 40n, LIFO: 40n, HAIRCUT: 40n });
  assert.deepEqual(total.values, { FIFO: 10n, LIFO: 10n, HAIRCUT: 10n });
});

test('Mainnet web3.js incident: direction, exact address and dust fan-out', () => {
  const address = 'FnvLGtucz4E1ppJHRTev6Qv4X7g8Pw6WPStHCcbAKbfx';
  const load = (name: string) =>
    normalize(fixture('web3-incident-' + name), registry.programs, registry.tips);
  const inbound = load('inbound'),
    outbound = load('outbound'),
    dust = load('dust');
  const payment = inbound.events.find((e) => e.kind === 'transfer')!;
  assert.equal(payment.target, address);
  assert.equal(payment.amount, '5148194528');
  const s = snapshot([inbound, outbound]);
  s.rootEventId = payment.id;
  s.rootAmount = payment.amount;
  assert.deepEqual(
    incidentAllocations(s, payment)?.map((v) => v.allocation?.amount),
    Array(3).fill('5148194528'),
  );
  const reverse = outbound.events.find((e) => e.kind === 'transfer')!;
  assert.equal(reverse.source, address);
  assert.equal(reverse.target, payment.source);
  assert.equal(directIncident(reverse), undefined);
  assert.equal(incidentAddress(reverse.target), undefined);
  const drops = dust.events.filter((e) => e.kind === 'transfer' && e.amount === '1');
  assert.ok(drops.some((e) => e.target === address));
  assert.ok(drops.some((e) => e.target !== address));
  for (const e of drops) assert.equal(!!directIncident(e), e.target === address);
  assert.equal(
    directIncident(
      dust.events.find((e) => e.target === 'FnvLr7fDHdh9otSGBv86KtHz7QokvvXc4vumuE6UxAfx')!,
    ),
    undefined,
  );
});
test('Direct incident transfer uses individual model allocations and evidenced SPL owner', () => {
  const address = 'FnvLGtucz4E1ppJHRTev6Qv4X7g8Pw6WPStHCcbAKbfx';
  const e = { ...event('out', 'B', 'C', '80', 2), targetOwner: address };
  const s = snapshot([
    tx([event('root', 'A', 'B', '50')], [balance('A', '50', '0'), balance('B', '100', '150')]),
    tx([e], [balance('B', '150', '70'), balance('C', '0', '80')]),
  ]);
  assert.deepEqual(
    incidentAllocations(s, e)?.map((v) => v.allocation?.amount),
    ['50', '0', '26'],
  );
  assert.equal(directIncident({ ...e, sourceOwner: address }), undefined);
});

test('History verification recomputes all models after a missing outflow and refill', () => {
  const root = tx(
    [event('root', 'A', 'B', '50')],
    [balance('A', '50', '0'), balance('B', '50', '100')],
  );
  const payment = tx(
    [event('payment', 'B', 'Z', '50', 4)],
    [balance('B', '100', '50'), balance('Z', '0', '50')],
  );
  const s = snapshot([root, payment]);
  s.coverage = [];
  const results = () =>
    (['LIFO', 'FIFO', 'HAIRCUT'] as const).map(
      (model) => calculate({ ...s, model }).allocations.payment,
    );
  assert.deepEqual(
    results().map((v) => v.amount),
    ['50', '0', '25'],
  );
  s.transactions.push(
    tx([event('spend', 'B', 'X', '50', 2)], [balance('B', '100', '50'), balance('X', '0', '50')]),
    tx([event('refill', 'Y', 'B', '50', 3)], [balance('B', '50', '100'), balance('Y', '50', '0')]),
  );
  const window = {
    address: 'B',
    fromSlot: 1,
    toSlot: 4,
    scope: 'slot-interval' as const,
    transactions: 3,
    reason: 'Provider response',
  };
  s.coverage = [{ ...window, status: 'partial', cursor: 'more' }];
  assert.ok(results().every((a) => a.status === 'uncertain'));
  s.coverage = [{ ...window, status: 'complete', toSlot: 3 }];
  // LIFO exhausted its tracked lot in the covered outflow; both other models still need slot 4.
  assert.deepEqual(
    results().map((a) => a.status),
    ['calculated', 'uncertain', 'uncertain'],
  );
  s.coverage = [{ ...window, status: 'complete' }];
  assert.deepEqual(
    results().map((v) => v.amount),
    ['0', '50', '12'],
  );
  assert.ok(results().every((a) => a.status === 'calculated' && !a.historyGap));
});

test('Connection search respects chronological direction and distinguishes shared recipients', () => {
  const records = [
    event('early', 'B', 'C', '8', 1),
    event('first', 'A', 'B', '10', 2),
    event('later', 'B', 'C', '6', 3),
    event('other', 'D', 'B', '4', 4),
  ];
  const s = snapshot(records.map((e) => tx([e])));
  assert.deepEqual(
    findConnections(s, ['A', 'B', 'C'], true, 0, 10).routes.map((r) => r.events.map((e) => e.id)),
    [['first', 'later']],
  );
  const shared = findConnections(s, ['D', 'A'], false, 0, 10);
  assert.equal(shared.routes.length, 0);
  assert.equal(shared.common[0][0], 'B');
  assert.equal(findConnections(s, ['A', 'C'], true, 0, 2).routes.length, 0);
});

test('A split swap is one route with all of its debits and credits, including in older maps', () => {
  const outputAsset = { ...SOL, mint: 'other', id: 'other', symbol: 'OTHER' };
  const origin = event('origin', 'A', 'B', '100', 1);
  const swapEvents = [
    event('debit-1', 'B', 'pool-1', '40', 2),
    event('debit-2', 'B', 'pool-2', '60', 2),
    { ...event('credit-1', 'vault-1', 'B', '3', 2), asset: outputAsset },
    { ...event('credit-2', 'vault-2', 'B', '7', 2), asset: outputAsset },
  ].map((e, ordinal) => ({ ...e, ordinal }));
  const swapTx = tx(swapEvents, [
    balance('B', '100', '0'),
    balance('pool-1', '0', '40'),
    balance('pool-2', '0', '60'),
    ...[
      ['vault-1', '3', '0'],
      ['vault-2', '7', '0'],
      ['B', '0', '10'],
    ].map(([account, pre, post]) => ({ account, pre, post, asset: outputAsset })),
  ]);
  swapTx.actions = [
    {
      id: 'split',
      signature: swapTx.signature,
      path: '0',
      protocol: 'Jupiter',
      program: 'test',
      kind: 'swap',
      instruction: 'swap',
      accounts: {},
      args: {},
      source: 'test',
      eventIds: swapEvents.map((e) => e.id),
      swap: { owner: 'B', input: ['debit-1', 'debit-2'], output: ['credit-1', 'credit-2'] },
    },
  ];
  const final = { ...event('payment', 'B', 'C', '10', 3), asset: outputAsset };
  const s = snapshot([
    tx([origin], [balance('A', '100', '0'), balance('B', '0', '100')]),
    swapTx,
    tx(
      [final],
      [
        { account: 'B', pre: '10', post: '0', asset: outputAsset },
        { account: 'C', pre: '0', post: '10', asset: outputAsset },
      ],
    ),
  ]);
  const routes = findConnections(s, ['A', 'C'], true, 0, 3, 1).routes;
  const path = [origin, ...swapEvents, final];
  assert.deepEqual(
    routes.map((r) => r.events),
    [path],
  );
  assert.deepEqual(resolveConnectionPath(s, ['origin', 'debit-2', 'credit-1', 'payment']), path);
  assert.equal(resolveConnectionPath(s, ['origin', 'missing']), undefined);
  const numbers = (rows: ReturnType<typeof pathAttribution>) =>
    rows.map((row) => row.allocation?.amount);
  assert.deepEqual(numbers(pathAttribution(s, path)), ['10', '10', '10']);
  assert.deepEqual(numbers(sourceAttribution(s, path)), ['10', '10', '10']);
  const partial = calculate(
    s,
    final.id,
    new Set(['origin', 'debit-1', 'credit-1', 'credit-2', 'payment']),
  ).allocations.payment;
  assert.equal(partial.amount, '4');
  assert.equal(partial.status, 'uncertain');
  const half = calculate({ ...s, rootAmount: '50' }, final.id);
  assert.equal(half.allocations.payment.amount, '5');
  assert.equal(
    BigInt(half.allocations['credit-1'].amount) + BigInt(half.allocations['credit-2'].amount),
    5n,
  );
  // The next customer of the same vault is outside this route. Its unrelated
  // history, including an unexplained vault balance, cannot alter the swap share.
  const otherCustomer = tx([
    { ...event('other', 'vault-1', 'unrelated', '1', 3), asset: outputAsset },
  ]);
  const later = { ...final, slot: 4, time: 4, signature: 'tx4' };
  const withVault = {
    ...s,
    transactions: [
      s.transactions[0],
      { ...swapTx, warnings: ['Unexplained change on vault-1'] },
      otherCustomer,
      tx([later], s.transactions[2].balances),
    ],
    coverage: [],
  };
  const selected = [origin, ...swapEvents, later];
  assert.ok(!ledgerForPath(withVault, selected).includes(otherCustomer));
  for (const { model, allocation } of pathAttribution(withVault, selected)) {
    assert.deepEqual(
      allocation,
      calculate({ ...withVault, model }, later.id, new Set(selected.map((e) => e.id))).allocations[
        later.id
      ],
    );
    assert.equal(allocation?.status, 'uncertain');
  }
});

test('Wallet connectivity distinguishes an exhausted source from an unverified contribution', () => {
  const events = [
    event('source', 'A', 'B', '10', 1),
    event('spend', 'B', 'D', '10', 2),
    event('refill', 'E', 'B', '10', 3),
    event('end', 'B', 'C', '10', 4),
  ];
  const opening = [
    ['A', '10', '0', 'B', '0', '10'],
    ['B', '10', '0', 'D', '0', '10'],
    ['E', '10', '0', 'B', '0', '10'],
    ['B', '10', '0', 'C', '0', '10'],
  ];
  const s = snapshot(
    events.map((e, i) => {
      const [a, pre, post, b, preB, postB] = opening[i];
      return tx([e], [balance(a, pre, post), balance(b, preB, postB)]);
    }),
  );
  const route = findConnections(s, ['A', 'C'], true, 0, 4, 1).routes[0];
  assert.deepEqual(
    route.events.map((e) => e.id),
    ['source', 'end'],
  );
  const rows = pathAttribution(s, route.events);
  assert.deepEqual(
    rows.map((v) => v.allocation?.amount),
    ['0', '0', '0'],
  );
  assert.equal(contributionStatus(rows), 'No contribution in any model');
  assert.equal(
    contributionStatus(pathAttribution({ ...s, coverage: [] }, route.events)),
    'Attribution uncertain',
  );
});

test('Connection depth counts intermediary wallets per requested segment and preserves chronology', () => {
  const s = snapshot([
    tx([event('ab', 'A', 'B', '10', 1)]),
    tx([event('cd-early', 'C', 'D', '5', 2)]),
    tx([event('bc', 'B', 'C', '8', 3)]),
    tx([event('cd', 'C', 'D', '7', 4)]),
    tx([event('de', 'D', 'E', '6', 5)]),
    tx([event('ef', 'E', 'F', '5', 6)]),
    tx([event('fg', 'F', 'G', '4', 7)]),
  ]);
  const paths = (addresses: string[], depth: number) =>
    findConnections(s, addresses, true, 0, 10, depth).routes.map((r) => r.events.map((e) => e.id));
  assert.deepEqual(paths(['A', 'B'], 0), [['ab']]);
  assert.deepEqual(paths(['A', 'C'], 0), []);
  assert.deepEqual(paths(['A', 'D'], 1), []);
  assert.deepEqual(paths(['A', 'D'], 2), [['ab', 'bc', 'cd']]);
  assert.deepEqual(paths(['A', 'D', 'G'], 2), [['ab', 'bc', 'cd', 'de', 'ef', 'fg']]);
  assert.deepEqual(paths(['A', 'G'], 4), []);
  assert.deepEqual(paths(['A', 'G'], 5), [['ab', 'bc', 'cd', 'de', 'ef', 'fg']]);
  assert.throws(() => paths(['A', 'D'], -1), RangeError);
  s.labels.push({
    address: 'B',
    label: 'Exchange',
    category: 'cex',
    source: 'test',
    updatedAt: '2026-01-01',
  });
  const withBoundary = { ...s, labels: [...s.labels] };
  assert.equal(findConnections(withBoundary, ['A', 'D'], true, 0, 10, 2).routes.length, 0);
  assert.equal(findConnections(withBoundary, ['A', 'B'], true, 0, 10, 2).routes.length, 1);
});

test('Connection search supports eight intermediaries and gives all pairs shortest routes first', () => {
  const chain = Array.from({ length: 9 }, (_, i) =>
    tx([event('leg' + i, 'wallet' + i, 'wallet' + (i + 1), '10', i + 1)]),
  );
  const s = snapshot(chain);
  const route = (depth: number) => findConnections(s, ['wallet0', 'wallet9'], true, 0, 10, depth);
  assert.equal(route(7).routes.length, 0);
  assert.deepEqual(
    route(8).routes.map((r) => r.events.map((e) => e.id)),
    [chain.map((t) => t.events[0].id)],
  );
  assert.throws(() => route(9), RangeError);

  const transfers = [
    tx([event('ab', 'A', 'B', '100', 1)]),
    ...Array.from({ length: 105 }, (_, i) => tx([event('bc' + i, 'B', 'C', '1', i + 2)])),
    tx([event('ac', 'A', 'C', '5', 110)]),
    tx([event('qc', 'Q', 'C', '6', 111)]),
    tx([event('cd', 'C', 'D', '7', 112)]),
  ];
  const busy = snapshot(transfers);
  const any = findConnections(busy, ['A', 'C', 'Q'], false, 0, 120, 8);
  assert.ok(any.limited);
  assert.equal(any.routes.length, 100);
  assert.deepEqual(
    any.routes.slice(0, 2).map((r) => r.events[0].id),
    ['ac', 'qc'],
  );
  assert.equal(new Set(any.routes.map((r) => r.events.at(-1)!.id)).size, 100);
  const ordered = findConnections(busy, ['A', 'C', 'D'], true, 0, 120, 8);
  assert.ok(ordered.limited);
  assert.deepEqual(
    ordered.routes[0].events.map((e) => e.id),
    ['ac', 'cd'],
  );
});

test('History expansion advances wallet frontiers in both directions without crossing services or dates', () => {
  const [start, end, a, b, c, d, service, past] = Array.from({ length: 8 }, (_, i) =>
    bs58.encode(Buffer.alloc(32, i + 1)),
  );
  const s = snapshot([
    tx([event('one', start, a, '5', 1)]),
    tx([event('two', a, b, '4', 2)]),
    tx([event('backTwo', c, d, '3', 3)]),
    tx([event('backOne', d, end, '2', 4)]),
    tx([event('toService', start, service, '2', 5)]),
    tx([event('outside', start, past, '2', 9)]),
  ]);
  s.labels = [
    {
      address: service,
      label: 'Exchange',
      category: 'cex',
      source: 'test',
      updatedAt: '2026-01-01',
    },
  ];
  const frontier = (depth: number) => new Set(historyCandidates(s, [start, end], depth, 0, 8));
  assert.deepEqual(frontier(0), new Set([start, end]));
  assert.deepEqual(frontier(1), new Set([start, end, a, d]));
  assert.deepEqual(frontier(2), new Set([start, end, a, b, c, d]));
});

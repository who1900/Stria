import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { orderedCalls } from '../packages/core/invocation-records.js';
import { verifyLotFills } from '../packages/core/lot-fills.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const { transactions, headers } = JSON.parse(readFileSync('tests/fixtures/lot-depth.json', 'utf8'));
function sample(i: number) {
  const raw = structuredClone(transactions[i]);
  const tx = normalize(raw, registry.programs, registry.tips);
  const leg = marketRoutes(tx)
    .flatMap((r) => r.legs)
    .find(
      (l) =>
        ['Phoenix', 'Archer'].includes(l.action.protocol) &&
        l.action.poolSwap.jupiterEvent?.inputAmount !== l.input.amount,
    )!;
  return { raw, tx, leg };
}

test('Split budgets, independent quote caps and multiple price levels agree with settlement and later finalized market headers', () => {
  const expected = [
    ['329667000', '329666270', '730', '330', 'output', undefined],
    ['1431522706', '1431521910', '796', '38842', 'output', '36855'],
    ['1438978902', '1438959178', '19724', '34659', 'output', undefined],
    ['58441528', '58441000', '528', '58441', 'input', undefined],
  ];
  expected.forEach((values, i) => {
    const { tx, leg } = sample(i);
    const { action, input, output } = leg,
      fill = action.poolSwap.lotFill!;
    assert.equal(jupiterComparison(tx, leg), 'lot-budget', tx.signature);
    assert.deepEqual(
      [fill.budget, input.amount, fill.remainder, fill.lots, fill.lotAsset, fill.costPerLot],
      values,
    );
    assert.match(
      fill.evidence,
      [
        /MakerFillEvent × 2/,
        /snapshot unavailable/,
        /2 fills .*Jupiter split/,
        /2 fills .*Jupiter split/,
      ][i],
    );
    // Headers independently check the inferred lot size. The decoder only
    // sees the historical transaction and never consults current markets.
    const header = headers[action.poolSwap.pool!],
      archer = action.protocol === 'Archer';
    const b = Buffer.from(header.data[0], 'base64'),
      offset = archer ? 40 : 48;
    const base = fill.lotAsset === 'input' ? input : output;
    assert.equal(header.owner, action.program);
    assert.equal(bs58.encode(b.subarray(offset, offset + 32)), base.asset.mint);
    assert.equal(b.readBigUInt64LE(archer ? 200 : 112), BigInt(fill.lotAmount));
    assert.equal(BigInt(fill.lotAmount) * BigInt(fill.lots), BigInt(base.amount));
  });
});

function rejected({ raw, tx, leg }: ReturnType<typeof sample>, reason: string) {
  verifyLotFills(tx, raw);
  assert.equal(leg.action.poolSwap.lotFill, undefined, reason);
  assert.equal(jupiterComparison(tx, leg), 'different-amounts', reason);
}

test('Phoenix bids require the actual quote cap, complete ordered fills and reconciled WSOL inventory', () => {
  for (const mutation of ['cap', 'minimum', 'tick', 'index', 'unwrap']) {
    const s = sample(mutation === 'cap' ? 1 : 2);
    const { leg, raw, tx } = s;
    const calls = orderedCalls(raw);
    const packet = calls.find((c) => c.path === leg.action.path)!;
    const log = calls.find((c) => c.program === packet.program && c.accounts.length === 1)!;
    const ix = (mutation === 'cap' || mutation === 'minimum' ? packet : log).ix;
    const b = Buffer.from(bs58.decode(ix.data));
    if (mutation === 'cap') b[12] ^= 1;
    if (mutation === 'minimum') b.writeBigUInt64LE(999999999n, 20);
    if (mutation === 'tick') b.writeBigUInt64LE(1n, 93 + 67 + 43);
    if (mutation === 'index') b[93 + 67 + 1] ^= 1;
    if (mutation === 'unwrap')
      tx.events.find((e) => e.kind === 'unwrap' && e.source === leg.input.source)!.amount = '0';
    ix.data = bs58.encode(b);
    rejected(s, mutation);
  }
});

test('Jupiter split proof requires all allocations and the actual preceding credit', () => {
  for (const mutation of ['weight', 'peer', 'credit']) {
    const s = sample(mutation === 'credit' ? 2 : 3),
      { tx, leg } = s;
    const router = tx.actions.find((a) =>
      Object.hasOwn(a.args.marketCalls ?? {}, leg.action.path),
    )!;
    if (mutation === 'weight') (router.args.route_plan as { bps: string }[])[0].bps = '1';
    if (mutation === 'peer')
      tx.actions.find(
        (a) => a !== leg.action && a.poolSwap?.jupiterEvent,
      )!.poolSwap!.jupiterEvent!.inputAmount = '1';
    if (mutation === 'credit')
      tx.events.find((e) => e.target === leg.input.source && e.kind === 'transfer')!.ordinal =
        leg.input.ordinal + 1;
    rejected(s, mutation);
  }
});

test('Archer rejects missing or inconsistent maker fills, including a conflicting order sequence', () => {
  for (const mutation of ['missing', 'sequence', 'quote', 'fee']) {
    const s = sample(0),
      logs: string[] = s.raw.meta.logMessages;
    const i = logs.findIndex((l) => l.startsWith('Program data: PA5CAczK'));
    const b = Buffer.from(logs[i].slice(14), 'base64');
    if (mutation === 'missing') logs.splice(i, 1);
    else {
      b[mutation === 'sequence' ? 50 : mutation === 'quote' ? 34 : 42] ^= 1;
      logs[i] = 'Program data: ' + b.toString('base64');
    }
    rejected(s, mutation);
  }
});

const caps = JSON.parse(readFileSync('tests/fixtures/route-input-caps.json', 'utf8'));

test('Orca Token Swap keeps the same accounting links when reopening a map from before cap decoding', () => {
  const raw = caps.transactions[0];
  const fresh = normalize(raw, registry.programs, registry.tips);
  const saved = structuredClone(fresh);
  const action = saved.actions.find((a) => a.protocol === 'Orca Token Swap')!;
  assert.ok(action.swap && action.poolSwap);
  for (const id of [action.poolSwap.input, action.poolSwap.output]) {
    assert.ok(action.eventIds.includes(id));
    assert.equal(saved.events.find((e) => e.id === id)?.actionId, action.id);
  }
  // The earlier decoder recorded ownership but had no cap fields.
  action.args = {};
  action.source =
    'https://github.com/orca-so/typescript-sdk/blob/main/src/public/utils/constants.ts';
  saved.poolDecoderVersion = 0;
  upgradePoolSwaps(saved, raw, registry);
  assert.deepEqual(saved.events, fresh.events);
  assert.deepEqual(saved.actions, fresh.actions);
});

test('An input platform fee changes the split only with matching rate, recipient and direct CPI', () => {
  for (const mutation of ['recipient', 'rate', 'nested', 'duplicate']) {
    const raw = structuredClone(caps.transactions[1]);
    const tx = normalize(raw, registry.programs, registry.tips);
    const leg = marketRoutes(tx)
      .flatMap((r) => r.legs)
      .find((l) => l.action.protocol === 'Phoenix')!;
    const fill = leg.action.poolSwap.lotFill!;
    assert.equal(jupiterComparison(tx, leg), 'lot-budget');
    assert.match(fill.evidence, /input fee 50 bps at 7\.14/);
    assert.deepEqual(
      [fill.budget, fill.spent, fill.remainder],
      ['143091945', '143064520', '27425'],
    );
    const fee = tx.events.find((e) => e.path === '7.14')!;
    if (mutation === 'recipient') fee.target = leg.input.target;
    if (mutation === 'rate') tx.actions.find((a) => a.path === '7')!.args.platform_fee_bps = '49';
    if (mutation === 'nested') orderedCalls(raw).find((c) => c.path === fee.path)!.ix.stackHeight++;
    if (mutation === 'duplicate') tx.events.push({ ...fee, amount: '0' });
    rejected({ raw, tx, leg }, mutation);
  }
});

test('Orca Token Swap enforces the instruction cap and minimum. Independent reserve arithmetic reproduces the actual debit', () => {
  const raw = structuredClone(caps.transactions[0]);
  const tx = normalize(raw, registry.programs, registry.tips);
  const leg = marketRoutes(tx)
    .flatMap((r) => r.legs)
    .find((l) => l.action.protocol === 'Orca Token Swap')!;
  const { input, output, action } = leg;
  assert.equal(jupiterComparison(tx, leg), 'input-limit');
  const cap = BigInt(String(action.args.maximum_amount_in));
  assert.equal(cap - BigInt(input.amount), 4271n);
  // Cross-check only. SPL Token Swap V1 state and checked_ceil_div in
  // token-swap/program/src/curve/constant_product.rs. The separately captured
  // finalized pool configuration is not supplied to the historical decoder.
  const header = caps.header.value,
    b = Buffer.from(header.data[0], 'base64');
  assert.equal(header.owner, action.program);
  assert.equal(b[291], 0);
  const vaults = [35, 67].map((i) => bs58.encode(b.subarray(i, i + 32)));
  assert.deepEqual(vaults.sort(), [input.target, output.source].sort());
  const reserve = (account: string, id: string) =>
    BigInt(tx.balances.find((v) => v.account === account && v.asset.id === id)!.pre);
  const x = reserve(input.target, input.asset.id),
    y = reserve(output.source, output.asset.id);
  const u = (i: number) => b.readBigUInt64LE(i);
  const fees = (cap * u(227)) / u(235) + (cap * u(243)) / u(251);
  const ceil = (a: bigint, d: bigint) => (a + d - 1n) / d;
  const next = ceil(x * y, x + cap - fees);
  assert.equal(y - next, BigInt(output.amount));
  assert.equal(ceil(x * y, next) - x + fees, BigInt(input.amount));
  for (const mutation of ['cap', 'minimum', 'authority']) {
    const changed = structuredClone(raw);
    const ix = orderedCalls(changed).find((c) => c.path === action.path)!.ix;
    const bytes = Buffer.from(bs58.decode(ix.data));
    if (mutation === 'cap') bytes.writeBigUInt64LE(BigInt(input.amount) - 1n, 1);
    if (mutation === 'minimum') bytes.writeBigUInt64LE(BigInt(output.amount) + 1n, 9);
    if (mutation === 'authority') ix.accounts[1] = input.source;
    ix.data = bs58.encode(bytes);
    const invalid = normalize(changed, registry.programs, registry.tips);
    assert.equal(
      invalid.actions.some((a) => a.path === action.path && a.poolSwap),
      false,
      mutation,
    );
  }
});

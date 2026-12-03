import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { marketRoutes } from '../packages/core/market-route.js';
import { alignNativeOrigin } from '../packages/core/native-settlement.js';
import { calculate } from '../packages/core/trace.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const [purchase, split] = read('tests/fixtures/native-withdrawals.json');
const [reopened] = read('tests/fixtures/orderbook-budgets.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);
function stable(raw: any, tx: ReturnType<typeof decode>) {
  const before = JSON.stringify(tx.events);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained ')), tx.warnings.join('\n'));
  upgradePoolSwaps(tx, raw, registry);
  assert.equal(JSON.stringify(tx.events), before);
}

test('A funded existing account unwraps the purchase before paying a fee and returning the closing SOL', () => {
  const tx = decode(purchase),
    route = marketRoutes(tx)[0];
  assert.deepEqual(
    route.inputs.map((e) => [e.kind, e.amount]),
    [
      ['unwrap', '9990000'],
      ['transfer', '10000'],
    ],
  );
  assert.equal(route.inputs[0].target, route.legs[0].input.source);
  const wrap = tx.events.find((e) => e.kind === 'wrap')!,
    close = tx.events.find((e) => e.path === '5')!;
  assert.equal(wrap.amount, '10000000');
  assert.equal(close.amount, '1488440');
  assert.match(close.warning!, /previously unsynced/);
  stable(purchase, tx);
  const origin = { rootEventId: close.id, rootAmount: '11478440' };
  alignNativeOrigin(origin, [tx]);
  assert.equal(origin.rootEventId, null);
});

test('A shared account self-transfer does not block the explicit SOL payout or reorder traced lots', () => {
  const tx = decode(split),
    route = marketRoutes(tx)[0],
    self = tx.events.find((e) => e.path === '0.11')!;
  assert.equal(self.source, self.target);
  assert.deepEqual(
    route.receipts.map((e) => [e.kind, e.path, e.amount]),
    [['unwrap', '0.12', '139630921']],
  );
  assert.equal(
    route.receipts[0].target,
    split.meta.innerInstructions[0].instructions[12].parsed.info.destination,
  );
  assert.ok(route.legs.every((l) => l.receipts.includes(route.receipts[0])));
  stable(split, tx);
  const root = tx.events.find((e) => e.path === '0.6')!;
  for (const model of ['FIFO', 'LIFO', 'HAIRCUT'] as const) {
    const s = {
      model,
      rootEventId: root.id,
      rootAmount: root.amount,
      days: 7,
      coverage: [],
      transactions: [tx],
    };
    const reference = calculate({
      ...s,
      transactions: [{ ...tx, events: tx.events.filter((e) => e !== self) }],
    });
    const all = calculate(s),
      filtered = calculate(
        s,
        undefined,
        new Set(tx.events.filter((e) => e !== self).map((e) => e.id)),
      );
    for (const result of [all, filtered]) {
      assert.equal(result.allocations[self.id].amount, '0');
      assert.deepEqual(
        result.allocations[route.receipts[0].id],
        reference.allocations[route.receipts[0].id],
      );
      assert.deepEqual(result.balances, reference.balances);
    }
    assert.match(
      calculate({ ...s, rootEventId: self.id, rootAmount: self.amount }).warnings[0],
      /no funds/,
    );
  }
});

test('A withdrawal inconsistent with account snapshots cannot create a receipt', () => {
  const raw = structuredClone(split);
  raw.meta.innerInstructions[0].instructions[12].parsed.info.amount = '139630920';
  const tx = decode(raw);
  assert.ok(!tx.events.some((e) => e.kind === 'unwrap'));
  assert.ok(tx.warnings.some((w) => w.startsWith('Unexplained WSOL')));
  assert.ok(tx.warnings.some((w) => w.startsWith('Unverified WSOL replay')));
});

test('Multiple withdrawals in one SPL batch retain distinct identities and execution order', () => {
  const raw = structuredClone(split);
  const instructions = raw.meta.innerInstructions[0].instructions;
  const self = instructions[11].parsed,
    withdrawal = instructions[12];
  const part = (amount: string) => ({
    type: 'unwrapLamports',
    info: { ...withdrawal.parsed.info, amount },
  });
  withdrawal.parsed = {
    type: 'batch',
    info: { instructions: [part('1'), self, part('139630920')] },
  };
  instructions.splice(11, 1);
  const tx = decode(raw);
  const batch = tx.events.filter((e) => e.batchIndex != null);
  assert.deepEqual(
    batch.map((e) => [e.batchIndex, e.kind, e.amount]),
    [
      [0, 'unwrap', '1'],
      [1, 'transfer', '279821'],
      [2, 'unwrap', '139630920'],
    ],
  );
  assert.equal(new Set(batch.map((e) => e.id)).size, 3);
  stable(raw, tx);
});

test('Closing and reopening the same token account starts a separate WSOL lifetime', () => {
  const tx = decode(reopened);
  const journal = tx.events.filter((e) => ['wrap', 'unwrap', 'close'].includes(e.kind));
  assert.deepEqual(
    journal.map((e) => [e.path, e.kind, e.amount]),
    [
      ['8', 'close', '1488440'],
      ['8', 'unwrap', '10000000000'],
      ['11', 'wrap', '10000000000'],
      ['15', 'close', '1488440'],
      ['15', 'unwrap', '1'],
    ],
  );
  // Recreate the old net-only journal. A saved reference to the single atom
  // must follow it to the second close, not the much larger first withdrawal.
  const legacy = structuredClone(tx);
  legacy.events = legacy.events.filter((e) => e.id !== journal[1].id && e.id !== journal[2].id);
  legacy.events.find((e) => e.id === journal[0].id)!.amount = '10001488439';
  legacy.events.find((e) => e.id === journal[3].id)!.amount = '1488441';
  legacy.events.find((e) => e.id === journal[4].id)!.path = '8';
  upgradePoolSwaps(legacy, reopened, registry);
  assert.deepEqual(legacy.events, tx.events);
  stable(reopened, tx);
});

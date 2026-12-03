import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { calculate } from '../packages/core/trace.js';

const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const registry = read('data/registry.json');
const raw = (name: string) => read('tests/fixtures/' + name + '.json');
const decode = (tx: any) => normalize(tx, registry.programs, registry.tips);
const claims = (tx: ReturnType<typeof decode>) =>
  tx.events.filter((e) => e.warning?.startsWith('Inferred account refund'));
const group = (t: any, i: number) =>
  t.meta.innerInstructions.find((g: any) => g.index === i).instructions;

test('DLMM rent and an inferred Hawksight forwarding share one credit without duplicating the Pump close', () => {
  const tx = decode(raw('position-refunds'));
  const [position, forward] = claims(tx);
  const pump = tx.events.find((e) => e.path === '8.0')!;
  assert.deepEqual(
    [position.path, position.amount, forward.path, forward.amount],
    ['6.2', '41899840', '8.1', '1346200'],
  );
  assert.equal(forward.source, pump.target);
  assert.equal(forward.kind, 'adjustment');
  assert.equal(forward.target, position.target);
  assert.match(forward.warning!, /Hawksight/);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained ')));
  for (const model of ['FIFO', 'LIFO', 'HAIRCUT'] as const) {
    const result = calculate({
      transactions: [tx],
      days: 7,
      coverage: [],
      model,
      rootEventId: pump.id,
      rootAmount: pump.amount,
    });
    assert.equal(result.allocations[forward.id].status, 'uncertain');
    assert.equal(
      result.allocations[tx.events.find((e) => e.path === '9.2')!.id].status,
      'uncertain',
    );
  }
});

test('A matched net credit cannot replace missing, unrelated or contradictory closure evidence', () => {
  for (const change of [
    'position',
    'event depth',
    'wrapper',
    'signer',
    'child',
    'amount',
    'extra CPI',
  ]) {
    const t = raw('position-refunds');
    const event = group(t, 6)[2],
      call = t.transaction.message.instructions[8],
      pump = group(t, 8);
    if (change === 'position') {
      const bytes = bs58.decode(event.data);
      bytes[16] ^= 1;
      event.data = bs58.encode(bytes);
    }
    if (change === 'event depth') event.stackHeight++;
    if (change === 'wrapper') call.programId = call.accounts[4];
    const i = t.transaction.message.accountKeys.findIndex(
      (a: any) => a.pubkey === call.accounts[1],
    );
    if (change === 'signer') t.transaction.message.accountKeys[i].signer = false;
    if (change === 'child') pump[0].accounts[1] = call.accounts[1];
    if (change === 'amount') t.meta.postBalances[i]++;
    if (change === 'extra CPI') pump.push({ ...pump[1], stackHeight: 2 });
    const tx = decode(t);
    assert.equal(claims(tx).length, 0, change);
    assert.ok(
      tx.warnings.some((w) => w.startsWith('Unexplained SOL')),
      change,
    );
  }
});

test('Jupiter final fill and cancellation return order state separately from escrow assets', () => {
  for (const name of ['order-closure', 'order-cancel']) {
    const t = raw(name),
      tx = decode(t);
    const [refund] = claims(tx);
    const ix = t.transaction.message.instructions.find((x: any) => x.programId === refund.program);
    assert.equal(refund.amount, '2540000');
    assert.equal(refund.source, ix.accounts[2]);
    assert.equal(refund.target, ix.accounts[1]);
    assert.ok(
      tx.events.some(
        (e) => e.kind === 'close' && e.source !== refund.source && e.target === refund.target,
      ),
    );
    assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
    const event = t.meta.innerInstructions
      .flatMap((g: any) => g.instructions)
      .find((x: any) => x.programId === refund.program);
    const bytes = bs58.decode(event.data);
    // A positive remaining maker balance or a foreign cancellation invalidates the proof.
    bytes[name === 'order-closure' ? 80 : 16] ^= 1;
    event.data = bs58.encode(bytes);
    assert.equal(claims(decode(t)).length, 0);
  }
});

test('Previously saved closure journals upgrade once with identical chronology and warnings', () => {
  for (const name of ['position-refunds', 'order-closure', 'order-cancel']) {
    const t = raw(name),
      fresh = decode(t),
      saved = structuredClone(fresh);
    const missing = claims(saved);
    saved.events = saved.events.filter((e) => !missing.includes(e));
    saved.warnings = saved.warnings.filter((w) => !missing.some((e) => e.warning === w));
    saved.poolDecoderVersion = 10;
    for (let i = 0; i < 2; i++) {
      upgradePoolSwaps(saved, t, registry);
      assert.deepEqual(saved.events, fresh.events);
      assert.deepEqual(saved.warnings, fresh.warnings);
    }
  }
});

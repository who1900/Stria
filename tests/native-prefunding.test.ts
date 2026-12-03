import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { calculate } from '../packages/core/trace.js';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { alignNativeOrigin } from '../packages/core/native-settlement.js';
import { SYSTEM, WSOL } from '../packages/core/types.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const registry = read('data/registry.json');
const { wrapped, order, origin } = read('tests/fixtures/native-prefunding.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('Funded WSOL initialization converts excess SOL and closes unspent tokens separately from rent', () => {
  const tx = decode(wrapped);
  const account = wrapped.transaction.message.instructions[0].parsed.info.newAccount;
  const events = tx.events.filter((e) => e.source === account || e.target === account);
  assert.deepEqual(
    events.map((e) => [e.path, e.kind, e.amount]),
    [
      ['0', 'rent', '1488440'],
      ['0', 'transfer', '1194049985'],
      ['1', 'wrap', '1194049985'],
      ['5.1', 'transfer', '1193499145'],
      ['6', 'close', '1488440'],
      ['6', 'unwrap', '550840'],
    ],
  );
  assert.match(events[0].evidence, /same-size ATA rent at instruction 3\.1/);
  assert.equal(events[2].asset.mint, WSOL);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained WSOL')));
  const before = structuredClone(tx.events);
  upgradePoolSwaps(tx, wrapped, registry);
  assert.deepEqual(tx.events, before);
});

test('Missing or unrelated ATA rent evidence cannot justify a split of the creation and closure', () => {
  for (const mutation of ['program', 'space', 'depth', 'target']) {
    const raw = structuredClone(wrapped);
    const child = raw.meta.innerInstructions.find((g: any) => g.index === 3).instructions[1];
    if (mutation === 'program') raw.transaction.message.instructions[3].programId = SYSTEM;
    if (mutation === 'space') child.parsed.info.space++;
    if (mutation === 'depth') child.stackHeight++;
    if (mutation === 'target')
      raw.transaction.message.instructions[3].parsed.info.account = child.parsed.info.source;
    const tx = decode(raw);
    assert.ok(
      tx.warnings.some((w) => w.startsWith('Unexplained WSOL')),
      mutation,
    );
    assert.equal(
      tx.events.find((e) => e.path === '0' && e.kind === 'rent')?.amount,
      '1195538425',
      mutation,
    );
  }
});

test('Order closure is explicitly inferred, independently corroborated by its creation transaction', () => {
  const tx = decode(order),
    refund = tx.events.find((e) => e.path === '0' && e.kind === 'close')!;
  assert.match(refund.warning!, /^Inferred rent refund .*ExecuteLimitOrder/);
  assert.ok(tx.warnings.includes(refund.warning!));
  for (const model of ['LIFO', 'FIFO', 'HAIRCUT'] as const) {
    const result = calculate({
      model,
      days: 7,
      transactions: [tx],
      rootEventId: refund.id,
      rootAmount: refund.amount,
      coverage: [],
    });
    assert.equal(result.allocations[refund.id].status, 'uncertain');
    assert.equal(result.allocations[refund.id].reason, refund.warning);
  }
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  const created = origin.meta.innerInstructions
    .flatMap((g: any) => g.instructions)
    .find(
      (x: any) =>
        x.programId === SYSTEM &&
        x.parsed?.type === 'createAccount' &&
        x.parsed.info.newAccount === refund.source,
    ).parsed.info;
  assert.equal(created.owner, refund.program);
  assert.equal(created.source, refund.target);
  assert.equal(String(created.lamports), refund.amount);
  assert.equal(refund.amount, '1717040');
  const before = structuredClone(tx.events);
  upgradePoolSwaps(tx, order, registry);
  assert.deepEqual(tx.events, before);
});

test('Opposite residues alone cannot identify an order refund', () => {
  for (const mutation of ['tag', 'credit', 'authority', 'reuse', 'signer']) {
    const raw = structuredClone(order),
      message = raw.transaction.message,
      ix = message.instructions[0];
    if (mutation === 'tag') ix.data = '1';
    if (mutation === 'credit') raw.meta.postBalances[0]++;
    if (mutation === 'authority') ix.accounts[6] = ix.accounts[0];
    if (mutation === 'reuse') message.instructions[1].accounts = [ix.accounts[5]];
    if (mutation === 'signer') message.accountKeys[0].signer = false;
    const tx = decode(raw);
    assert.ok(!tx.events.some((e) => e.path === '0' && e.kind === 'close'), mutation);
    assert.ok(
      tx.warnings.some((w) => w.startsWith('Unexplained SOL')),
      mutation,
    );
  }
});

test('Saved gross selections follow the principal once, and an ambiguous partial selection requires a choice', () => {
  for (const kind of ['rent', 'close']) {
    const tx = decode(wrapped);
    const root = tx.events.find(
      (e) => e.kind === kind && e.path === (kind === 'rent' ? '0' : '6'),
    )!;
    const principal = tx.events.find(
      (e) => e.path === root.path && e.kind === (kind === 'rent' ? 'transfer' : 'unwrap'),
    )!;
    const gross = BigInt(root.amount) + BigInt(principal.amount);
    const full = { rootEventId: root.id, rootAmount: String(gross) };
    alignNativeOrigin(full, [tx]);
    alignNativeOrigin(full, [tx]);
    assert.deepEqual(full, { rootEventId: principal.id, rootAmount: principal.amount });
    const partial = { rootEventId: root.id, rootAmount: String(gross - 1n) };
    alignNativeOrigin(partial, [tx]);
    assert.equal(partial.rootEventId, null);
    assert.match(tx.warnings.at(-1)!, /partial origin/);
    const invalid = { rootEventId: root.id, rootAmount: String(gross + 1n) };
    alignNativeOrigin(invalid, [tx]);
    assert.equal(invalid.rootAmount, String(gross + 1n));
  }
});

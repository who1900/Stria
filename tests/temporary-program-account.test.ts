import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const raw = read('tests/fixtures/temporary-program-account.json');
const registry = read('data/registry.json');
const decode = (data: any) => normalize(data, registry.programs, registry.tips);

test('A temporary program account returns its funding only by inference, separately from a real payment', () => {
  const tx = decode(raw);
  const funding = tx.events.find((e) => e.path === '1.0')!;
  const refund = tx.events.find((e) => e.kind === 'close')!;
  assert.equal(refund.source, funding.target);
  assert.equal(refund.target, funding.source);
  assert.equal(refund.amount, funding.amount);
  assert.equal(refund.amount, '1026160');
  assert.match(refund.warning!, /^Inferred temporary account refund/);
  assert.match(refund.evidence, /inferred at last use 6/);
  assert.equal(tx.events.find((e) => e.path === '6.0')?.amount, '3395');
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  const saved = structuredClone(tx);
  saved.events = saved.events.filter((e) => e.id !== refund.id);
  saved.warnings = saved.warnings.filter((w) => w !== refund.warning);
  for (let pass = 0; pass < 2; pass++) {
    upgradePoolSwaps(saved, raw, registry);
    assert.deepEqual(saved.events, tx.events);
    assert.deepEqual(saved.warnings, tx.warnings);
  }
});

test('Reject unproven ownership, reuse, opaque calls, ambiguous balances and missing confirmation', () => {
  for (const mutation of [
    'owner',
    'reused',
    'destination',
    'nested',
    'otherCredit',
    'logs',
    'signer',
    'survived',
  ]) {
    const data = structuredClone(raw),
      msg = data.transaction.message,
      m = data.meta;
    const info = m.innerInstructions.find((g: any) => g.index === 1).instructions[0].parsed.info;
    const position = (key: string) => msg.accountKeys.findIndex((a: any) => a.pubkey === key);
    if (mutation === 'owner') info.owner = msg.instructions[4].programId;
    if (mutation === 'reused') msg.instructions[2].accounts.push(info.newAccount);
    if (mutation === 'destination')
      msg.instructions[6].accounts = msg.instructions[6].accounts.filter(
        (a: string) => a !== info.source,
      );
    if (mutation === 'nested')
      m.innerInstructions.find((g: any) => g.index === 6).instructions[0].stackHeight++;
    if (mutation === 'otherCredit') m.postBalances[1]++;
    if (mutation === 'logs') m.logMessages = m.logMessages.slice(0, -1);
    if (mutation === 'signer') msg.accountKeys[position(info.source)].signer = false;
    if (mutation === 'survived') m.postBalances[position(info.newAccount)]++;
    const tx = decode(data);
    assert.ok(!tx.events.some((e) => e.kind === 'close' && e.source === info.newAccount), mutation);
    assert.ok(
      tx.warnings.some((w) => w.startsWith('Unexplained SOL')),
      mutation,
    );
  }
});

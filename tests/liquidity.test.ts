import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProgramSpec } from '../packages/core/idl.js';
import { normalize } from '../packages/core/normalize.js';
import { poolMovements, withdrawalWindow } from '../packages/core/liquidity.js';
const registry = JSON.parse(readFileSync('data/registry.json', 'utf8')) as {
  programs: ProgramSpec[];
  tips: string[];
};
const load = (name: string) =>
  normalize(
    JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8')),
    registry.programs,
    registry.tips,
  );

test('PumpSwap LP burn debits and credits both real vault legs, with native redemption', () => {
  const t = load('pool-withdraw');
  const result = poolMovements([t]);
  assert.equal(result.length, 1);
  assert.deepEqual(
    result[0].legs.map((l) => [l.sourceAmount, l.receipt.amount, l.after]),
    [
      ['3659281', '3659281', '10003565'],
      ['615170', '615170', '1681722'],
    ],
  );
  assert.equal(result[0].legs[1].redeemed?.target, result[0].destination);
  assert.deepEqual(withdrawalWindow(result, 0).bps, [2678, 2678]);
  assert.equal(
    poolMovements([{ ...t, events: t.events.filter((e) => e.kind !== 'burn') }]).length,
    0,
  );
});
test('Pump migration distinguishes gross source debit, pool funding, boost and subsequent swap', () => {
  const t = load('pool-migrate');
  const [m] = poolMovements([t]);
  assert.equal(m.kind, 'migration');
  const quote = m.legs[1];
  assert.deepEqual(
    [quote.sourceAmount, m.migrationFee, quote.receipt.amount, quote.after],
    ['85005359131', '15000001', '84990359130', '67903557531'],
  );
  assert.deepEqual(
    quote.onward.map((e) => e.amount),
    ['17584505303', '497703704'],
  );
  assert.equal(quote.onward[0].target, m.boostVault);
  assert.equal(poolMovements([{ ...t, failed: true }]).length, 0);
  assert.equal(
    poolMovements([{ ...t, events: t.events.filter((e) => e.id !== quote.receipt.id) }]).length,
    0,
  );
  assert.equal(
    poolMovements([{ ...t, actions: t.actions.filter((a) => a.instruction !== 'create_pool') }])
      .length,
    0,
  );
  assert.deepEqual(
    poolMovements([{ ...t, actions: t.actions.map((a) => ({ ...a, innerEnd: undefined })) }])[0]
      .legs,
    m.legs,
  );
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize, applyTransferFees } from '../packages/core/normalize.js';
import { marketRoutes } from '../packages/core/market-route.js';
import { alignWithheldOrigin, transferFee, feeCandidates } from '../packages/core/transfer-fees.js';
import { TOKEN22 } from '../packages/core/types.js';
const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const schedules = read('tests/fixtures/jupiter-fee-schedules.json').accounts;
function fixture() {
  return normalize(
    read('tests/fixtures/token-withholding.json'),
    read('data/registry.json').programs,
  );
}
test('Use the active mint schedule, round up and cap in raw units', () => {
  const s = {
    owner: TOKEN22,
    slot: 4 * 432000,
    older: { epoch: 2, maximumFee: '10', transferFeeBasisPoints: 1 },
    newer: { epoch: 3, maximumFee: '3', transferFeeBasisPoints: 500 },
  };
  assert.equal(transferFee(1n, 3 * 432000 - 1, s)?.amount, 1n);
  assert.equal(transferFee(10000n, 3 * 432000, s)?.amount, 3n);
  assert.equal(transferFee(10n, 432000, s), undefined);
  assert.equal(transferFee(10n, s.slot + 1, s), undefined);
  assert.equal(transferFee(10n, s.slot, { ...s, owner: 'other' }), undefined);
});
test('Two Token-2022 credits reconcile only with independent matching mint rates. Gross route funding and old event ids survive', () => {
  const tx = fixture(),
    [mint] = feeCandidates(tx),
    rate = schedules[mint],
    before = structuredClone(tx);
  assert.equal(tx.warnings.length, 2);
  for (const change of [{ transferFeeBasisPoints: 99 }, { maximumFee: '1' }]) {
    applyTransferFees(tx, {
      [mint]: { ...rate, older: { ...rate.older, ...change }, newer: { ...rate.newer, ...change } },
    });
    assert.deepEqual(tx, before);
  }
  applyTransferFees(tx, schedules);
  assert.deepEqual(tx.warnings, []);
  assert.equal(tx.hash, before.hash);
  const fees = tx.events.filter((e) => e.target.startsWith('withheld:'));
  assert.deepEqual(
    fees.map((e) => e.amount),
    ['124230134', '856276048'],
  );
  for (const fee of fees) {
    const e = tx.events.find((e) => e.id + ':withheld' === fee.id)!;
    const gross = before.events.find((x) => x.id === e.id)!.amount;
    assert.equal(BigInt(e.amount) + BigInt(fee.amount), BigInt(gross));
    const origin = { rootEventId: e.id, rootAmount: gross };
    alignWithheldOrigin(origin, [tx]);
    assert.equal(origin.rootAmount, e.amount);
  }
  const [route] = marketRoutes(tx);
  assert.equal(
    route.inputs.reduce((n, e) => n + BigInt(e.amount), 0n),
    98050618101n,
  );
  const once = structuredClone(tx);
  applyTransferFees(tx, tx.transferFeeSchedules!);
  assert.deepEqual(tx, once);
});

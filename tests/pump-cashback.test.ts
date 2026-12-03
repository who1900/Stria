import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { normalize } from '../packages/core/normalize.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { mapSignals } from '../packages/core/map-signals.js';
import type { Snapshot } from '../packages/core/types.js';
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const registry = read('data/registry.json');
const [buy, sell] = read('tests/fixtures/pump-cashback.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('Pump buy and sell cashback require a matching program event and payment to the accumulator', () => {
  for (const [raw, value] of [
    [buy, '3855134'],
    [sell, '7668993'],
  ]) {
    const tx = decode(raw);
    const leg = marketRoutes(tx)
      .flatMap((r) => r.legs)
      .find((l) => l.action.protocol === 'Pump AMM')!;
    const reward = leg.action.poolSwap.cashback!;
    const event = tx.events.find((e) => e.id === reward.transfer)!;
    assert.equal(event.amount, value);
    assert.equal(event.targetOwner, reward.accumulator);
    assert.ok(leg.action.poolSwap.fees?.includes(event.id));
    assert.ok(!leg.receipts.includes(event));
    assert.ok(
      mapSignals({ transactions: [tx], labels: [] } as unknown as Snapshot)
        .get(event.id)
        ?.some((s) => s.role === 'cashback'),
    );
    if (raw === buy) {
      assert.equal(jupiterComparison(tx, leg), 'fees');
      assert.equal(leg.action.poolSwap.jupiterEvent?.inputAmount, '433274191');
      assert.equal(leg.input.amount, '429204882');
    }
  }
});

test('Pump cashback rejects wrong recipient, event authority, execution depth, amount or missing report', () => {
  for (const mutation of ['recipient', 'authority', 'depth', 'amount', 'missing']) {
    const raw = structuredClone(buy);
    const ix = raw.meta.innerInstructions.find((g: any) => g.index === 6).instructions;
    if (mutation === 'recipient') ix[0].accounts[23] = ix[0].accounts[10];
    if (mutation === 'authority') ix[6].accounts[0] = ix[0].accounts[1];
    if (mutation === 'depth') ix[6].stackHeight++;
    if (mutation === 'amount') ix[5].parsed.info.tokenAmount.amount = '3855133';
    if (mutation === 'missing') ix.splice(6, 1);
    const tx = decode(raw);
    const leg = marketRoutes(tx)[0].legs[0];
    assert.equal(leg.action.poolSwap.cashback, undefined, mutation);
    assert.equal(jupiterComparison(tx, leg), 'different-amounts', mutation);
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize } from '../packages/core/normalize.js';
import { marketRoutes } from '../packages/core/market-route.js';
import { isSanctum } from '../packages/core/sanctum.js';

const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const registry = read('data/registry.json');
const deposit = read('tests/fixtures/jupiter-settlement.json')[8];
const withdraw = read('tests/fixtures/sanctum-withdraw.json');
const decode = (raw: unknown) => normalize(raw, registry.programs, registry.tips);

test('Sanctum deposits unwrap the WSOL principal and prove the pool mint before paying the user', () => {
  const tx = decode(deposit),
    [route] = marketRoutes(tx);
  assert.deepEqual(route.warnings, []);
  const [leg] = route.legs;
  assert.equal(leg.action.poolSwap.pool, null);
  assert.deepEqual(leg.action.poolSwap.settlement, {
    kind: 'stake-deposit',
    address: '8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr',
  });
  assert.deepEqual(
    [leg.input.path, leg.input.amount, leg.output.path, leg.output.amount],
    ['5.3', '5020949980543', '5.8', '4106224504437'],
  );
  assert.ok(
    leg.action.eventIds.includes(tx.events.find((e) => e.path === '5.7' && e.kind === 'mint')!.id),
  );
  assert.deepEqual(route.receipts, [leg.output]);
  assert.equal(leg.onward.find((m) => m.event.path === '6.2')?.maxAmount, '4106224504437');
});

test('JitoSOL redemption connects the preceding Orca fill to the user receipt, splitting the burn and both fees', () => {
  const tx = decode(withdraw),
    [route] = marketRoutes(tx);
  assert.deepEqual(route.warnings, []);
  const [, orca, leg] = route.legs;
  assert.equal(leg.action.poolSwap.pool, null);
  assert.deepEqual(leg.action.poolSwap.settlement, {
    kind: 'stake-withdraw',
    address: 'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb',
    retained: { account: 'D3DxbHp7YvgdD2iH8GfsGWdFE5gp37aoYjp4jW5jNMjH', amount: '132' },
  });
  assert.equal(leg.input.kind, 'burn');
  assert.equal(leg.input.amount, '1010603');
  const fee = tx.events.find((e) => e.id === leg.action.poolSwap.fees?.[0])!;
  assert.equal(fee.amount, '1012');
  assert.equal(BigInt(leg.input.amount) + BigInt(fee.amount), BigInt(orca.output.amount));
  assert.ok(orca.onward.some((m) => m.nextActionId === leg.action.id));
  assert.equal(leg.output.amount, '1328617');
  assert.deepEqual(
    route.receipts.map((e) => e.path),
    ['2.18'],
  );
  assert.ok(route.legs.every((l) => l.receipts[0] === route.receipts[0]));
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained ')));
});

test('Sanctum rejects mismatched pool state, out-of-scope mint and inconsistent withdrawal or fee evidence', () => {
  for (const [sample, index, edit] of [
    [
      deposit,
      5,
      (ix: any[]) => {
        ix[5].accounts[0] = ix[5].accounts[1];
      },
    ],
    [
      deposit,
      5,
      (ix: any[]) => {
        ix[7].stackHeight = 3;
      },
    ],
    [
      withdraw,
      2,
      (ix: any[]) => {
        ix[14].parsed.info.lamports++;
      },
    ],
    [
      withdraw,
      2,
      (ix: any[]) => {
        ix[13].parsed.info.tokenAmount.amount = '1013';
      },
    ],
    [
      withdraw,
      2,
      (ix: any[]) => {
        ix[16].parsed.info.tokenAmount.amount = '1328616';
      },
    ],
  ] as const) {
    const raw = structuredClone(sample);
    edit(raw.meta.innerInstructions.find((g: any) => g.index === index).instructions);
    assert.ok(!decode(raw).actions.some((a) => isSanctum(a.program) && a.poolSwap));
  }
});

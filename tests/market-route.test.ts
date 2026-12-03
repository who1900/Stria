import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
function fixture(name: string) {
  return normalize(
    JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8')),
    registry.programs,
    registry.tips,
  );
}

test('Nested Jupiter split settles once to the user, then a sibling PumpSwap spends it', () => {
  const tx = fixture('jupiter-shared-split');
  const [route, other] = marketRoutes(tx);
  assert.equal(route.router?.path, '4.2');
  assert.equal(route.router?.innerEnd, 19);
  assert.deepEqual(
    route.inputs.map((e) => e.path),
    ['4.3'],
  );
  assert.deepEqual(route.warnings, []);
  assert.deepEqual(
    route.legs.map((l) => l.action.path),
    ['4.4', '4.9', '4.12'],
  );
  const [first, orca, parallel] = route.legs;
  assert.equal(first.onward[0].nextActionId, orca.action.id);
  // 1,762 units were already on the temporary USDC account.
  assert.deepEqual([first.onward[0].minAmount, first.onward[0].maxAmount], ['58101', '59863']);
  assert.equal(route.receipts.length, 1);
  const [receipt] = route.receipts;
  assert.equal(receipt.path, '4.18');
  assert.equal(receipt.amount, '1445880991');
  assert.equal(receipt.targetOwner, '824YhYnnXfMTgajygdr5zfN9MCJpvKwo3D8Ckazdks9A');
  assert.notEqual(receipt.targetOwner, orca.output.targetOwner);
  for (const leg of route.legs) assert.deepEqual(leg.receipts, [receipt]);
  assert.deepEqual(
    [orca, parallel].map((l) => [l.onward[0].minAmount, l.onward[0].maxAmount]),
    [
      ['179432314', '179432314'],
      ['1266448677', '1266448677'],
    ],
  );
  assert.equal(other.legs.length, 1);
  assert.equal(other.legs[0].action.path, '4.20');
  assert.equal(orca.onward[1].nextActionId, other.legs[0].action.id);
  assert.equal(other.legs[0].output.path, '4.22'); // Output paid before the vault debit.
});

test('Jupiter sums the two USDC source debits only within its route and ignores legacy event CPIs', () => {
  const tx = fixture('jupiter-merge');
  const meteora = tx.actions.find((a) => a.path === '2.3')!;
  // Some historical supplemental parsers classified the two self-emitted
  // event records below the DLMM invocation as standalone swap actions.
  for (const path of ['2.6', '2.7'])
    tx.actions.push({
      ...meteora,
      id: 'old:' + path,
      path,
      innerEnd: Number(path.slice(2)) + 1,
      instruction: 'SwapEvent',
      poolSwap: undefined,
      swap: undefined,
      eventIds: [],
    });
  const [route] = marketRoutes(tx);
  assert.deepEqual(route.warnings, []);
  assert.deepEqual(
    route.inputs.map((e) => [e.path, e.amount]),
    [
      ['2.1', '2277596'],
      ['2.4', '6249534'],
    ],
  );
  assert.deepEqual(
    route.receipts.map((e) => [e.path, e.amount]),
    [['2.12', '420367874421']],
  );
  assert.deepEqual(
    route.legs.map((l) => l.receipts.map((e) => e.path)),
    [['2.12'], ['2.12'], ['2.12']],
  );
  const [orca, meteoraLeg, pump] = route.legs;
  assert.deepEqual(
    [orca, meteoraLeg].map((l) => l.onward.map((m) => [m.event.path, m.minAmount, m.maxAmount])),
    [
      [
        ['2.13', '32653792', '33225315'],
        ['2.14', '0', '571523'],
      ],
      [
        ['2.13', '90647630', '91219153'],
        ['2.14', '0', '571523'],
      ],
    ],
  );
  assert.equal(orca.onward[0].nextActionId, pump.action.id);
});

test('PumpSwap splits through Raydium → Orca and BisonFi; receipts stay branch-specific', () => {
  const [route] = marketRoutes(fixture('jupiter-branch'));
  assert.equal(route.router?.instruction, 'route_v2');
  assert.deepEqual(route.warnings, []);
  assert.deepEqual(
    route.legs.map((l) => l.receipts.map((e) => e.path)),
    [['3.16', '3.19'], ['3.16'], ['3.16'], ['3.19']],
  );
  assert.equal(
    route.receipts.reduce((n, e) => n + BigInt(e.amount), 0n),
    6977913n,
  );
  const [pump, ray, orca, bison] = route.legs;
  assert.deepEqual(
    pump.onward.map((m) => [m.nextActionId, m.minAmount, m.maxAmount]),
    [
      [ray.action.id, '6935339', '6935339'],
      [bison.action.id, '95205150', '95205150'],
    ],
  );
  assert.equal(ray.onward[0].nextActionId, orca.action.id);
  assert.deepEqual(
    orca.onward.map((m) => [m.event.path, m.mixed]),
    [
      ['6', true],
      ['8', true],
    ],
  );
});

test('Neither shared owner nor identical amount bridges a different token account or mint', () => {
  for (const mismatch of ['account', 'mint', 'time']) {
    const tx = fixture('jupiter-shared-split');
    const output = tx.events.find((e) => e.path === '4.6')!;
    const payment = tx.events.find((e) => e.path === '4.10')!;
    if (mismatch === 'account') payment.source = output.target + '-other';
    if (mismatch === 'mint') payment.asset = { ...payment.asset, mint: 'different' };
    if (mismatch === 'time') payment.ordinal = output.ordinal - 1;
    const [route] = marketRoutes(tx);
    assert.deepEqual(route.legs[0].onward, []);
    assert.deepEqual(route.legs[0].receipts, []);
  }
});

test('A missing stage remains a gap even with a known destination', () => {
  const tx = fixture('jupiter-branch');
  delete tx.actions.find((a) => a.path === '3.11')!.poolSwap;
  const [route] = marketRoutes(tx);
  assert.match(route.warnings.join(' '), /3 of 4/);
  assert.match(route.warnings.join(' '), /Raydium/);
  assert.deepEqual(
    route.legs[0].receipts.map((e) => e.path),
    ['3.19'],
  );
  assert.deepEqual(
    route.receipts.map((e) => e.path),
    ['3.16', '3.19'],
  );
  assert.deepEqual(marketRoutes({ ...tx, failed: true }), []);
});

test('An unsupported Jupiter venue retains its actual program, without borrowing a neighbouring pool', () => {
  const raw = JSON.parse(readFileSync('tests/fixtures/sale-silv-route.json', 'utf8'))[4];
  const tx = normalize(raw, registry.programs, registry.tips);
  const [route] = marketRoutes(tx);
  const program = 'ALPHAQmeA7bjrVuccPsYPiCvsi428SNwte66Srvs4pHA';
  assert.ok(route.warnings.some((w) => w.includes('3.7') && w.includes(program)));
  assert.ok(!route.legs.some((l) => l.action.path === '3.7'));
  assert.ok(!route.warnings.some((w) => w.includes('Tokenkeg')));
});

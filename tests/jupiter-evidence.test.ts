import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize, applyTransferFees } from '../packages/core/normalize.js';
import { marketRoutes, jupiterComparison } from '../packages/core/market-route.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const samples = read('tests/fixtures/jupiter-settlement.json');
const programs = read('data/registry.json').programs;
const decode = (raw: any) => normalize(raw, programs);

test('Jupiter V1 and V2 corroborate amounts without promoting inferred pool layouts', () => {
  for (const i of [0, 1, 4]) {
    const t = decode(samples[i]),
      r = marketRoutes(t).find((r) => r.router?.protocol === 'Jupiter')!;
    assert.equal((r.router!.args.route_plan as unknown[]).length, r.legs.length);
    assert.match(r.router!.source, /idl.solana.com/);
    const bison = r.legs.filter((l) => l.action.protocol === 'BisonFi');
    assert.equal(bison.length, i === 4 ? 2 : 1);
    for (const leg of bison) {
      assert.equal(leg.action.poolSwap.inferred, true);
      assert.equal(jupiterComparison(t, leg), 'exact');
      assert.match(leg.action.poolSwap.jupiterEvent!.variant, /BisonFi/);
    }
    assert.equal(
      new Set(bison.map((l) => l.action.poolSwap.jupiterEvent!.index)).size,
      bison.length,
    );
  }
});

test('A changed amount is disclosed. Wrong authority, program, depth or trailing bytes cannot confirm a fill', () => {
  function changed(edit: (ix: any) => void) {
    const raw = structuredClone(samples[0]),
      ix = raw.meta.innerInstructions.find((g: any) => g.index === 1).instructions[13];
    edit(ix);
    const t = decode(raw),
      leg = marketRoutes(t)
        .flatMap((r) => r.legs)
        .find((l) => l.action.protocol === 'BisonFi')!;
    return jupiterComparison(t, leg);
  }
  assert.equal(
    changed((ix) => {
      ix.accounts[0] = ix.programId;
    }),
    'absent',
  );
  assert.equal(
    changed((ix) => {
      ix.stackHeight++;
    }),
    'absent',
  );
  assert.equal(
    changed((ix) => {
      ix.data = bs58.encode([...bs58.decode(ix.data), 0]);
    }),
    'absent',
  );
  // The first record after the vector header is BisonFi. Change the
  // reported exact input, then (separately) the reported venue program.
  for (const [offset, expected] of [
    [32, 'different-amounts'],
    [80, 'absent'],
  ] as const) {
    assert.equal(
      changed((ix) => {
        const b = bs58.decode(ix.data);
        b[20 + offset] ^= 1;
        ix.data = bs58.encode(b);
      }),
      expected,
    );
  }
});
test('Undecodable future plan keeps the existing route but never earns exact evidence', () => {
  const raw = structuredClone(samples[0]),
    ix = raw.transaction.message.instructions[1];
  ix.data = bs58.encode([...bs58.decode(ix.data), 0]);
  const t = decode(raw),
    r = marketRoutes(t)[0];
  assert.equal(r.legs.length, 3);
  assert.equal(r.router!.args.jupiterSchema, undefined);
  assert.ok(t.warnings.some((w) => w.includes('Trailing instruction bytes')));
  assert.ok(r.legs.every((l) => !l.action.poolSwap.jupiterEvent));
});
test('Fee comparison follows the corrected journal. RFQ budget is distinct from the actual maker payment', () => {
  const t = decode(read('tests/fixtures/token-withholding.json'));
  applyTransferFees(t, read('tests/fixtures/jupiter-fee-schedules.json').accounts);
  assert.equal(marketRoutes(t)[0].legs.filter((l) => jupiterComparison(t, l) === 'fees').length, 2);
  const rfq = decode(samples[7]);
  assert.equal(jupiterComparison(rfq, marketRoutes(rfq)[0].legs[0]), 'quote-budget');
});

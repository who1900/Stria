import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize } from '../packages/core/normalize.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { whaleProgram } from '../packages/core/whale.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const examples = read('tests/fixtures/whale.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('WhaleStreet binds both swap directions and keeps the pool inferred even with exact Jupiter evidence', () => {
  for (const [i, path, paid, received] of [
    [0, '3.0', '1388671875', '20455672555'],
    [1, '4.12', '61088850', '4084265'],
  ] as const) {
    const tx = decode(examples[i]);
    const route = marketRoutes(tx).find((r) =>
      r.legs.some((l) => l.action.program === whaleProgram),
    )!;
    const leg = route.legs.find((l) => l.action.program === whaleProgram)!;
    assert.deepEqual(route.warnings, []);
    assert.ok(route.inputs.length && leg.receipts.length);
    assert.equal(leg.action.path, path);
    assert.equal(leg.action.poolSwap.pool, 'Hhugr5Bw2NpmM4zKgDcQpypnVG7UPjcFFtHeaTbz764h');
    assert.equal(leg.action.poolSwap.inferred, true);
    assert.equal(leg.input.amount, paid);
    assert.equal(leg.output.amount, received);
    assert.equal(jupiterComparison(tx, leg), 'exact');
    if (i === 0) {
      assert.notEqual(leg.input.sourceOwner, leg.action.accounts.user);
      assert.equal(leg.output.targetOwner, leg.input.sourceOwner);
    }
  }
});

test('WhaleStreet rejects mismatched accounts, direction, debit, authorities and unsupported data', () => {
  const mutations: ((ix: any, debit: any, credit: any) => void)[] = [
    (ix) => {
      ix.accounts[4] = ix.accounts[3];
    },
    (ix) => {
      ix.accounts[0] = ix.accounts[1];
    },
    (ix) => {
      ix.accounts[7] = ix.programId;
    },
    (_, debit) => {
      debit.parsed.info.authority = whaleProgram;
    },
    (_, __, credit) => {
      credit.parsed.info.authority = whaleProgram;
    },
    (ix) => {
      ix.data = bs58.encode(bs58.decode(ix.data).slice(0, -1));
    },
    ...[0, 8, 16, 24].map((pos) => (ix: any) => {
      const b = bs58.decode(ix.data);
      b[pos] ^= pos === 24 ? 2 : 1;
      ix.data = bs58.encode(b);
    }),
  ];
  for (const change of mutations) {
    const raw = structuredClone(examples[0]);
    const [ix, debit, credit] = raw.meta.innerInstructions.find(
      (g: any) => g.index === 3,
    ).instructions;
    change(ix, debit, credit);
    assert.ok(!decode(raw).actions.some((a) => a.program === whaleProgram && a.poolSwap));
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { flintProgram } from '../packages/core/flint.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const example = read('tests/fixtures/flint.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('Flint binds both SPL batch payments to the spot market and shared USDC market', () => {
  const tx = decode(example);
  const route = marketRoutes(tx).find((r) =>
    r.legs.some((l) => l.action.program === flintProgram),
  )!;
  assert.deepEqual(route.warnings, []);
  assert.deepEqual(
    route.legs.map((l) => l.action.protocol),
    ['Riptide', 'Flint', 'Scorch'],
  );
  const leg = route.legs[1];
  const { action, input, output } = leg;
  assert.equal(action.path, '3.4');
  assert.equal(action.poolSwap.pool, 'Gh47987W3vMCgppwTtFsj4aB8BTUEhbVUPsH4yTne8Z7');
  assert.equal(action.poolSwap.inferred, true);
  assert.equal(input.targetOwner, 'Dj9TPFLUsN9BmGMMC3GEbRb2Nuu3q5RMCQ7rzY8tg1Ww');
  assert.equal(input.targetOwner, action.args.globalMarket);
  assert.equal(output.sourceOwner, action.poolSwap.pool);
  assert.deepEqual([input.path, input.batchIndex, input.amount], ['3.5', 0, '9881932']);
  assert.deepEqual([output.path, output.batchIndex, output.amount], ['3.5', 1, '9892814']);
  assert.equal(jupiterComparison(tx, leg), 'exact');
});

test('Flint rejects unsupported data, wrong market roles and unbound batch transfers', () => {
  const mutations: ((ix: any, payments: any[]) => void)[] = [
    (ix) => {
      [ix.accounts[2], ix.accounts[3]] = [ix.accounts[3], ix.accounts[2]];
    },
    (ix) => {
      ix.accounts[3] = ix.accounts[0];
    },
    (ix) => {
      [ix.accounts[5], ix.accounts[7]] = [ix.accounts[7], ix.accounts[5]];
    },
    (ix, payments) => {
      payments[0].info.authority = ix.accounts[2];
    },
    (ix, payments) => {
      payments[1].info.authority = ix.accounts[3];
    },
    (_, payments) => payments.reverse(),
    ...[0, 1, 9, 10].map((offset) => (ix: any) => {
      const bytes = bs58.decode(ix.data);
      bytes[offset] ^= 1;
      ix.data = bs58.encode(bytes);
    }),
  ];
  for (const change of mutations) {
    const raw = structuredClone(example);
    const instructions = raw.meta.innerInstructions.find((g: any) => g.index === 3).instructions;
    change(instructions[4], instructions[5].parsed.info.instructions);
    assert.ok(!decode(raw).actions.some((a) => a.program === flintProgram && a.poolSwap));
  }
});

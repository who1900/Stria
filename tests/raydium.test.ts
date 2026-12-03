import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalize } from '../packages/core/normalize.js';
import { decodePoolSwaps } from '../packages/core/raydium.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const fixture = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/raydium-' + name + '.json', 'utf8'));

test('Raydium binds the executed pool and exact transfer instructions across AMM, CPMM and CLMM', () => {
  for (const [name, pool, input, output] of [
    ['amm-v2', '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', '4.0', '4.1'],
    ['cpmm', 'J767ucWzRCeBbfs1nQgsWaMvtkCnCtoUVq94tpmVtGa7', '2.10', '2.11'],
    ['clmm', '3nMFwZXwY1s1M5s8vYAHqd4wGs4iSxXE4LRoUMMYqEgF', '0.4', '0.5'],
  ]) {
    const tx = normalize(fixture(name), registry.programs);
    assert.deepEqual(
      tx.actions.flatMap((a) => a.poolSwap ?? []),
      [
        {
          pool,
          input: tx.events.find((e) => e.path === input)!.id,
          output: tx.events.find((e) => e.path === output)!.id,
        },
      ],
    );
  }
});

test('A transfer in a sibling invocation cannot complete a pool swap', () => {
  const raw = fixture('clmm');
  raw.meta.innerInstructions[0].instructions[5].stackHeight = 2;
  const tx = normalize(raw, registry.programs);
  assert.equal(
    tx.actions.some((a) => a.poolSwap),
    false,
  );
});

test('Older AMM snapshots recover the venue once without changing accounting events', () => {
  const raw = fixture('amm-v2');
  const tx = normalize(raw, registry.programs);
  const expected = tx.actions.find((a) => a.poolSwap)!.poolSwap;
  delete tx.poolDecoderVersion;
  tx.actions = [];
  for (const event of tx.events) delete event.actionId;
  const before = structuredClone(tx.events);
  decodePoolSwaps(tx, raw);
  decodePoolSwaps(tx, raw);
  assert.deepEqual(
    tx.actions.map((a) => a.poolSwap),
    [expected],
  );
  assert.deepEqual(tx.events, before);
});

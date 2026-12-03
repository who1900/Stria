import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalize } from '../packages/core/normalize.js';
import { isOrderBook } from '../packages/core/other-markets.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const samples = JSON.parse(readFileSync('tests/fixtures/venue-other.json', 'utf8'));

test('Market addresses and settlements match the executed mainnet instructions', () => {
  const expected = [
    ['Manifest', 'E1XDrrALLZJuzicaw7xBfQeSsFCWsZ6tY3dthWuB7GiU', '3.1', '3.2'],
    ['Phoenix', 'EKmGhX4PYx14iKYsXmBgL5eLrQbix8PxU2Jfdk8XN5ue', '2.7', '2.6'],
    ['Mercurial', 'UXD3M3N6Hn1JjbxugKguhJVHbYm8zHvdF5pNf7dumd5', '3.1', '3.2'],
    ['MetaDAO', '3szfyfczcGxe6zpTQQBfnkF24SMakWChxp3aU68HNYij', '2.10', '2.11'],
    ['JupLend AMM', 'Etb72AHGeCAcD72s3PVtzdQGnkYNd2ny4ULb6YgKi58', '1.10', '1.13'],
    ['Archer', '2Tk1fXG1RuEAqqttVWj2DLXSHabb6QvsTJDFqFZa1uT2', '0.4', '0.5'],
    ['Riptide', 'GuDynk1kXNuPX1ixLnjLQ6HXeTdtMWqUMRt31iexLQJo', '3.1', '3.2'],
    ['Kipseli', '7yD7gfXv49SFxhx9uTc11dEd7Nj98rGWeYMdZJgheZbG', '1.7', '1.8'],
  ];
  for (const [i, [name, pool, input, output]] of expected.entries()) {
    const raw = structuredClone(samples[i]);
    const tx = normalize(raw, registry.programs);
    const action = tx.actions.find((a) => a.protocol === name && a.poolSwap);
    assert.ok(action?.poolSwap, name);
    assert.equal(action.poolSwap.pool, pool, name);
    assert.equal(tx.events.find((e) => e.id === action.poolSwap?.input)?.path, input, name);
    assert.equal(tx.events.find((e) => e.id === action.poolSwap?.output)?.path, output, name);
    assert.equal(isOrderBook(action.program), ['Manifest', 'Phoenix'].includes(name));
    assert.equal(!!action.poolSwap.inferred, ['Archer', 'Riptide', 'Kipseli'].includes(name));
    if (!action.poolSwap.inferred) continue;
    const [outer, inner] = output.split('.').map(Number);
    raw.meta.innerInstructions.find((g: any) => g.index === outer).instructions[
      inner
    ].parsed.info.authority = raw.transaction.message.accountKeys[0].pubkey;
    assert.ok(
      !normalize(raw, registry.programs).actions.some((a) => a.poolSwap?.pool === pool),
      name,
    );
  }
});

test('JupLend settlement cannot be supplied by an unrelated nested invocation', () => {
  const raw = structuredClone(samples[4]);
  const inner = raw.meta.innerInstructions.find((g: any) => g.index === 1).instructions;
  assert.equal(inner[12].programId, inner[7].accounts[20]);
  inner[12].programId = raw.transaction.message.accountKeys[0].pubkey;
  assert.ok(
    !normalize(raw, registry.programs).actions.some(
      (a) => a.protocol === 'JupLend AMM' && a.poolSwap,
    ),
  );
});

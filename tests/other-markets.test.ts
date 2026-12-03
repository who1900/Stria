import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import bs58 from 'bs58';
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
    assert.equal(!!action.poolSwap.inferred, ['Archer', 'Kipseli'].includes(name));
    if (!action.poolSwap.inferred && name !== 'Riptide') continue;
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

test('Synthetic Archer SDK payload uses atom limits. The real 19-byte trade stays inferred', () => {
  const raw = structuredClone(samples[5]);
  const decode = () =>
    normalize(raw, registry.programs).actions.find((a) => a.protocol === 'Archer' && a.poolSwap);
  const old = decode()!;
  assert.equal(old.poolSwap?.inferred, true);
  const ix = raw.meta.innerInstructions
    .flatMap((g: any) => g.instructions)
    .find((i: any) => i.programId === old.program);
  const bytes = Buffer.alloc(23);
  bytes[0] = 15;
  bytes[17] = 1;
  bytes.writeBigUInt64LE(27000000n, 1);
  bytes.writeBigUInt64LE(26973189n, 9);
  ix.data = bs58.encode(bytes);
  const exact = decode()!;
  assert.ok(exact.poolSwap && !exact.poolSwap.inferred);
  assert.match(exact.source, /ballista-tech\/archer-sdk/);
  bytes.writeBigUInt64LE(26973190n, 9);
  ix.data = bs58.encode(bytes);
  assert.equal(decode(), undefined);
});

test('Riptide decodes exact-in partial fills and rejects an invalid limit, direction or Borsh flag', () => {
  const decode = (t: any) =>
    normalize(t, registry.programs).actions.find((a) => a.protocol === 'Riptide' && a.poolSwap);
  const a = decode(samples[6])!;
  assert.deepEqual(a.args, {
    amountIn: '425617',
    amountIsTokenA: true,
    slippageTolerance: 'None',
    allowPartialFill: true,
  });
  for (const mutation of [
    'direction',
    'flag',
    'tooLarge',
    'minimum',
    'unsupported',
    'partial',
    'full',
  ]) {
    const raw = structuredClone(samples[6]);
    const ix = raw.meta.innerInstructions
      .flatMap((g: any) => g.instructions)
      .find((i: any) => i.programId === a.program);
    let b = Buffer.from(bs58.decode(ix.data));
    if (mutation === 'direction') b[9] = 0;
    if (mutation === 'flag') b[11] = 2;
    if (mutation === 'unsupported') b[10] = 3;
    if (mutation === 'tooLarge') b.writeBigUInt64LE(425616n, 1);
    if (mutation === 'partial' || mutation === 'full') {
      b.writeBigUInt64LE(425618n, 1);
      b[11] = Number(mutation === 'partial');
    }
    if (mutation === 'minimum') {
      b = Buffer.concat([b.subarray(0, 10), Buffer.alloc(10)]);
      b[10] = 2;
      b.writeBigUInt64LE(1243541n, 11);
    }
    ix.data = bs58.encode(b);
    assert.equal(!!decode(raw), mutation === 'partial', mutation);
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

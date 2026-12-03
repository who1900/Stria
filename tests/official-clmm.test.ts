import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const programs = read('data/registry.json').programs;
const raw = (name: string) => read('tests/fixtures/' + name + '.json');
const decode = (tx: any, protocol: string) =>
  normalize(tx, programs).actions.find((a) => a.protocol === protocol && a.poolSwap);

test('Byreal dynamic swap keeps the real instruction name, including on saved maps', () => {
  const original = raw('jupiter'),
    tx = normalize(original, programs);
  const a = tx.actions.find((a) => a.protocol === 'Byreal' && a.poolSwap)!;
  assert.equal(a.instruction, 'swap_v3_dyn');
  assert.equal(a.poolSwap!.pool, '23XoPQqGw9WMsLoqTu8HMzJLD6RnXsufbKyWPLJywsCT');
  assert.equal(a.args.is_base_input, true);
  assert.ok(!a.poolSwap!.inferred);
  assert.match(a.source, /byreal-git\/byreal-clmm\/blob\/[a-f0-9]{40}\/idl/);
  const id = a.id,
    expected = structuredClone(a);
  a.instruction = 'swap_v2';
  a.source = 'https://solscan.io/tx/' + tx.signature;
  a.args = {};
  a.poolSwap!.inferred = true;
  tx.poolDecoderVersion = 6;
  upgradePoolSwaps(tx, original);
  assert.deepEqual(
    tx.actions.find((x) => x.id === id),
    expected,
  );
});

test('Pancake checks both exact-output bounds and the v2 mint and payer roles', () => {
  const out = raw('cctp'),
    a = decode(out, 'PancakeSwap CLMM')!;
  assert.equal(a.instruction, 'swap');
  assert.equal(a.args.is_base_input, false);
  assert.match(a.source, /idl.solana.com/);
  assert.ok(!a.poolSwap!.inferred);
  const ix = out.meta.innerInstructions.find((g: any) => g.index === 3).instructions[0];
  const bytes = Buffer.from(bs58.decode(ix.data));
  bytes.writeBigUInt64LE(1n, 16);
  ix.data = bs58.encode(bytes);
  assert.equal(decode(out, 'PancakeSwap CLMM'), undefined);
  for (const pos of [0, 9, 11]) {
    const input = raw('venue-legacy');
    assert.equal(decode(input, 'PancakeSwap CLMM')?.instruction, 'swap_v2');
    const call = input.meta.innerInstructions.find((g: any) => g.index === 0).instructions[8];
    call.accounts[pos] = call.accounts[12];
    assert.equal(decode(input, 'PancakeSwap CLMM'), undefined);
  }
});

test('Fusion binds direction, amount and the complete supplemental account vector', () => {
  const tx = raw('fusion-clmm'),
    a = decode(tx, 'DefiTuna Fusion')!;
  assert.equal(a.poolSwap!.pool, 'CzgRYcH2eEv4hybzRGkKMaDGLfVKvW2qdADanJhwryTZ');
  assert.ok(!a.poolSwap!.inferred);
  assert.deepEqual(a.args, {
    amount: '56535',
    other_amount_threshold: '0',
    sqrt_price_limit: '0',
    amount_specified_is_input: true,
    a_to_b: true,
    remaining_accounts_info: { slices: [{ accounts_type: 'SupplementalTickArrays', length: 2 }] },
  });
  const ix = tx.meta.innerInstructions.find((g: any) => g.index === 5).instructions[0];
  const bytes = Buffer.from(bs58.decode(ix.data));
  for (const [offset, value] of [
    [8, 0],
    [40, 2],
    [41, 0],
    [42, 0],
    [43, 2],
    [47, 9],
    [48, 1],
  ]) {
    const changed = Buffer.from(bytes);
    changed[offset] = value;
    ix.data = bs58.encode(changed);
    assert.equal(decode(tx, 'DefiTuna Fusion'), undefined);
  }
});

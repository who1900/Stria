import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';

const [denali, vault] = JSON.parse(readFileSync('tests/fixtures/denali-vault.json', 'utf8'));
const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const decode = (raw: unknown) => normalize(raw, registry.programs, registry.tips);

test('Reverse Denali and The Vault BuyLst recover actual Jupiter executions', () => {
  for (const [raw, name, pool, variant, input, output] of [
    [
      denali,
      'Denali',
      '7Y6PqbXUAWHBDxF6Qr35wLb8w8C6U9ufJ12LRJuDsVGH',
      'DenaliV2',
      '3682886',
      '30810',
    ],
    [
      vault,
      'The Vault',
      '9nyw5jxhzuSs88HxKJyDCsWBZMhxj2uNXsFcyHF5KBAb',
      'VaultLiquidBuyLst',
      '153747',
      '129972',
    ],
  ] as const) {
    const tx = decode(raw);
    const [route] = marketRoutes(tx);
    assert.deepEqual(route.warnings, []);
    assert.ok(route.inputs.length && route.receipts.length);
    const leg = route.legs.find((l) => l.action.protocol === name)!;
    assert.equal(leg.action.poolSwap.pool, pool);
    assert.equal(leg.action.poolSwap.jupiterEvent?.variant, variant);
    assert.equal(!!leg.action.poolSwap.inferred, raw === denali);
    assert.equal(leg.input.amount, input);
    assert.equal(leg.output.amount, output);
    for (const stage of route.legs) assert.equal(jupiterComparison(tx, stage), 'exact');
  }
});

function modify(raw: any, index: number, edit: (ix: any, bytes: Buffer, inner: any[]) => void) {
  const copy = structuredClone(raw);
  const inner = copy.meta.innerInstructions.find((g: any) => g.index === index).instructions;
  const ix = inner[0],
    bytes = Buffer.from(bs58.decode(ix.data));
  edit(ix, bytes, inner);
  ix.data = bs58.encode(bytes);
  return decode(copy).actions.find((a) => a.program === ix.programId && a.poolSwap);
}

test('Denali checks direction, mints, token programs, amounts and both transfer authorities', () => {
  const reject = (edit: Parameters<typeof modify>[2]) =>
    assert.equal(modify(denali, 1, edit), undefined);
  for (const direction of [0, 2])
    reject((_, b) => {
      b[8] = direction;
    });
  for (const index of [2, 4, 6, 10])
    reject(({ accounts: a }) => {
      [a[index], a[index + 1]] = [a[index + 1], a[index]];
    });
  reject((_, b) => {
    b[9] ^= 1;
  });
  for (const i of [1, 2])
    reject((ix, _, inner) => {
      inner[i].parsed.info.authority = ix.accounts[2];
    });
});

test('BuyLst binds an exact output and optional input cap to the observed SPL movements', () => {
  const reject = (edit: Parameters<typeof modify>[2]) =>
    assert.equal(modify(vault, 6, edit), undefined);
  reject((_, b) => {
    b.writeBigUInt64LE(129973n, 8);
  });
  reject((_, b) => {
    b.writeBigUInt64LE(153746n, 17);
  });
  reject((_, b) => {
    b[16] = 0;
  }); // None cannot have trailing bytes.
  reject((_, b) => {
    b[16] = 2;
  });
  for (const i of [0, 1, 3, 4, 5, 6, 11, 13])
    reject((ix) => {
      ix.accounts[i] = ix.accounts[7];
    });
  reject((ix, _, inner) => {
    inner[7].parsed.info.authority = ix.accounts[2];
  });
  const higher = modify(vault, 6, (_, b) => {
    b.writeBigUInt64LE(160000n, 17);
  });
  assert.equal(higher?.args.maximum_lamports_in, '160000');
  const copy = structuredClone(vault);
  const ix = copy.meta.innerInstructions.find((g: any) => g.index === 6).instructions[0];
  ix.data = bs58.encode([...bs58.decode(ix.data).slice(0, 16), 0]);
  const action = decode(copy).actions.find((a) => a.program === ix.programId && a.poolSwap);
  assert.ok(action);
  assert.equal(action.args.maximum_lamports_in, undefined);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import bs58 from 'bs58';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const samples = JSON.parse(readFileSync('tests/fixtures/venue-extra.json', 'utf8'));
const decode = (raw: unknown) => normalize(raw, registry.programs, registry.tips);

test('Mainnet swaps bind the pool, debit and payout to a single call, including both BonkSwap directions', () => {
  const expected = [
    [0, 'DexLab', '4KizLX56YSbTtc8NJQWDBz3iiwSTpJRHFUXAvB4v6MM3', '1476072', '21872396', true],
    [
      0,
      'SPL Token Swap',
      'AmHUjHKfSFP34D4VgPsviFNjWrvTN761Yazvv2eKAsSz',
      '5879388',
      '87207183',
      false,
    ],
    [
      1,
      'BonkSwap',
      '5MMaArf3NgUjaDqYZiwYP2wbXLd8myKmmYzBzzqdfYSb',
      '10850717',
      '535004139159',
      false,
    ],
    [2, 'Aldrin', '4GUniSDrCAZR3sKtLa1AWC8oyYubZeKJQ8KraQmy3Wt5', '787060', '11673844', false],
    [
      3,
      'Orca V1',
      'Hj45HZesMQD4ghdU7GuskiMyYBfxLnfibqKNgdaj8284',
      '5485488052138',
      '20018684',
      false,
    ],
    [4, 'Omnipair', 'Cp2nGCWWfqkUmPR3pPKoR376Fti8wuYRFrSWJZq1a9SA', '26808215', '61980809', false],
    [5, 'Denali', '7Y6PqbXUAWHBDxF6Qr35wLb8w8C6U9ufJ12LRJuDsVGH', '169089', '20263971', true],
    [
      6,
      'Sanctum Prop S',
      'Gqr26oiiadsxBNAWUejQbPvVZ6VkouUDTDLqouTQQ84E',
      '18694430',
      '15294216',
      true,
    ],
    [7, 'BonkSwap', '6HKTeLZ5H1nap4eFGvPnCoRgkyoz3N8SEiApPjU3TUqq', '596025', '22161210385', false],
  ] as const;
  for (const [i, name, pool, input, output, inferred] of expected) {
    const raw = structuredClone(samples[i]);
    const tx = decode(raw);
    const action = tx.actions.find((a) => a.protocol === name && a.poolSwap);
    assert.ok(action?.poolSwap, name);
    const fill = action.poolSwap;
    const event = (id: string) => tx.events.find((e) => e.id === id)!;
    assert.equal(fill.pool, pool, name);
    assert.equal(!!fill.inferred, inferred, name);
    assert.equal(event(fill.input).amount, input, name);
    assert.equal(event(fill.output).amount, output, name);
    if (name === 'BonkSwap') {
      assert.deepEqual(
        fill.fees?.map((id) => event(id).amount),
        ['0'],
      );
      assert.equal(action.args.x_to_y, i === 7);
      assert.equal(action.args.price_limit, i === 7 ? '0' : String((1n << 128n) - 1n));
    }
    const [outer, inner] = event(fill.output).path.split('.').map(Number);
    raw.meta.innerInstructions.find((g: any) => g.index === outer).instructions[
      inner
    ].parsed.info.authority = action.accounts.user;
    assert.ok(!decode(raw).actions.some((a) => a.poolSwap?.pool === pool), name);
  }
});

test('Jupiter reports the Orca cap. A one-atom change breaks that explanation', () => {
  const raw = structuredClone(samples[3]);
  const compare = () => {
    const tx = decode(raw);
    const leg = marketRoutes(tx)
      .flatMap((r) => r.legs)
      .find((l) => l.action.protocol === 'Orca V1');
    assert.ok(leg);
    assert.equal(leg.input.amount, '5485488052138');
    assert.equal(leg.action.poolSwap.jupiterEvent?.inputAmount, '5485488270808');
    return jupiterComparison(tx, leg);
  };
  assert.equal(compare(), 'input-limit');
  const ix = raw.meta.innerInstructions.find((g: any) => g.index === 0).instructions[7];
  const bytes = Buffer.from(bs58.decode(ix.data));
  bytes.writeBigUInt64LE(5485488270809n, 1);
  ix.data = bs58.encode(bytes);
  assert.equal(compare(), 'different-amounts');
});

test('Reject inconsistent amounts, directions, token mints, fee recipients and unsupported instruction variants', () => {
  const reject = (
    i: number,
    outer: number,
    inner: number,
    change: (ix: any, bytes: Buffer) => void,
  ) => {
    const raw = structuredClone(samples[i]);
    const ix = raw.meta.innerInstructions.find((g: any) => g.index === outer).instructions[inner];
    const bytes = Buffer.from(bs58.decode(ix.data));
    change(ix, bytes);
    ix.data = bs58.encode(bytes);
    assert.ok(
      !decode(raw).actions.some((a) => a.program === ix.programId && a.poolSwap),
      ix.programId,
    );
  };
  reject(3, 0, 7, (_, b) => b.writeBigUInt64LE(5485488052137n, 1));
  reject(0, 4, 8, (_, b) => b.writeBigUInt64LE(87207184n, 9));
  reject(1, 3, 3, (_, b) => {
    b[32] = 1;
  });
  reject(7, 2, 3, (ix) => {
    ix.accounts[10] = ix.accounts[9];
  });
  reject(2, 3, 0, (_, b) => {
    b[24] = 2;
  });
  reject(4, 0, 0, (ix) => {
    ix.accounts[8] = ix.accounts[7];
  });
  reject(5, 0, 6, (_, b) => {
    b[17] = 1;
  });
  reject(6, 5, 0, (_, b) => b.writeBigUInt64LE(18694431n, 1));
});

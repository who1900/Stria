import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { closedBars } from '../apps/api/pool-reference.js';
import { weighted, covers } from '../apps/web/src/PoolPanel.js';
import { execution } from '../packages/core/execution-price.js';
import { registry } from '../apps/api/registry.js';
const raw = JSON.parse(readFileSync('tests/fixtures/socket-split.json', 'utf8'));
test('Socket binds both vault pairs to the pool state, keeps the router and upgrades older maps', () => {
  const tx = normalize(raw, registry.programs, registry.tips);
  const pools = () => tx.actions.filter((a) => a.poolSwap).map((a) => a.poolSwap!.pool);
  const expected = [
    '3nQAMo837oPuGCGELcw2wo7C9hUUchsMWCneiPHFFdur',
    '71GHcjkwmtM7HSWBuqzjEp96prcNNwu1wpUywXiytREU',
  ];
  assert.deepEqual(pools(), expected);
  const ids = tx.events.map((e) => e.id);
  tx.actions = tx.actions.filter((a) => !a.poolSwap);
  tx.poolDecoderVersion = 13;
  upgradePoolSwaps(tx, raw, registry);
  assert.deepEqual(pools(), expected);
  assert.deepEqual(
    tx.events.map((e) => e.id),
    ids,
  );
  const fill = execution(
    tx,
    tx.events.find((e) => e.kind === 'unwrap')!,
  )!;
  assert.equal(fill.path, '3');
  const rows = tx.actions
    .filter((a) => a.poolSwap)
    .map((a) => {
      const event = (id: string) => tx.events.find((e) => e.id === id)!;
      const input = event(a.poolSwap!.input),
        output = event(a.poolSwap!.output);
      return {
        from: input.asset.mint,
        to: output.asset.mint,
        input: input.amount,
        output: output.amount,
        price: 0,
        pool: a.poolSwap!.pool!,
        venue: a.protocol!,
        path: a.path,
        source: '',
        bars: [],
        latest: undefined,
      };
    });
  assert.ok(covers(fill, rows));
  assert.ok(!covers(fill, rows.slice(1)));
  assert.equal(weighted(rows, [1, 3], true), 0.5);
  assert.equal(
    weighted(
      [
        { ...rows[0], input: '3' },
        { ...rows[1], input: '1' },
      ],
      [1, 3],
      false,
    ),
    1.5,
  );
});
test('rejects altered SolFi amount and incorrect Lifinity vault positions', () => {
  const altered = structuredClone(raw);
  const ix = altered.meta.innerInstructions.flatMap((g: any) => g.instructions);
  const a = ix.find((i: any) => i.programId.startsWith('SoLFi')),
    b = ix.find((i: any) => i.programId.startsWith('2wT8'));
  a.data = a.data.slice(0, -5) + '11111';
  [b.accounts[5], b.accounts[6]] = [b.accounts[6], b.accounts[5]];
  const tx = normalize(altered, registry.programs, registry.tips);
  assert.equal(tx.actions.filter((a) => a.poolSwap).length, 0);
});
test('reconstruction excludes the open minute, preserves missing minutes and the closing signature', () => {
  const trades = [2, 5, 1, 3, 7, 100].map((price, i) => ({
    price,
    time: [0, 5, 10, 59, 123, 180][i],
    signature: String(i),
    slot: i,
    index: 0,
    order: i,
    volume: 2,
  }));
  const bars = closedBars(trades, 180);
  assert.deepEqual(
    bars.map((b) => b.time),
    [0, 120],
  );
  assert.deepEqual(bars[0], {
    time: 0,
    open: 2,
    high: 5,
    low: 1,
    close: 3,
    volumeQuote: 8,
    count: 4,
    last: trades[3],
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import bs58 from 'bs58';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const samples = JSON.parse(readFileSync('tests/fixtures/venue-settlements.json', 'utf8'));
const decode = (raw: unknown) => normalize(raw, registry.programs, registry.tips);

test('Obsidian compact and flagged calls bind the reverse trade to both vaults', () => {
  // Older mainnet trades in the opposite direction to the original WSOL sell.
  const examples = JSON.parse(readFileSync('tests/fixtures/venue-obsidian.json', 'utf8'));
  const expected = [
    ['498919202', '7425486894'],
    ['9800000', '145708660'],
  ];
  for (const [i, raw] of examples.entries()) {
    const tx = decode(raw);
    const action = tx.actions.find((a) => a.protocol === 'Obsidian' && a.poolSwap);
    assert.ok(action?.poolSwap?.inferred);
    const input = tx.events.find((e) => e.id === action.poolSwap?.input)!;
    const output = tx.events.find((e) => e.id === action.poolSwap?.output)!;
    assert.deepEqual([input.amount, output.amount], expected[i]);
    assert.deepEqual([input.asset.symbol, output.asset.symbol], ['USDC', 'WSOL']);
    const reject = (change: (ix: any) => void) => {
      const bad = structuredClone(raw);
      const ix = bad.meta.innerInstructions
        .flatMap((g: any) => g.instructions)
        .find((x: any) => x.programId === action.program);
      change(ix);
      assert.ok(!decode(bad).actions.some((a) => a.program === action.program && a.poolSwap));
    };
    reject((ix) => {
      [ix.accounts[6], ix.accounts[7]] = [ix.accounts[7], ix.accounts[6]];
    });
    reject((ix) => {
      ix.accounts.pop();
    });
    reject((ix) => {
      ix.data = bs58.encode([...bs58.decode(ix.data).slice(0, 9), 2]);
    });
  }
});

test('Mainnet routes bind all executions to Jupiter, keeping observed market layouts inferred', () => {
  const expected = [
    ['jivoFx6M', 'BinaryFiV3', 1, '7iPvXtv3qJ6ZVJhB8nKh62xvgXqmbsJNzCDCCA7uitQ9'],
    ['5eb3Q1cr', 'BinaryFiV4', 4, 'F7mQKBd1r7gj78KdqFucxbvfE83nX1EjDco9YcBCDEFv'],
    ['4eGbBWuG', 'ObsidianV2', 4, 'AtssQD4BpztiaK3q1JvYyjE9j53FQiV2cBgYZHMCFF7n'],
    ['2L81YET2', 'JupiterLendRedeem', 1, '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ'],
    ['22WKiYx7', 'HyloRouterV2', 3, 'J1KqodmuXBdRZZbiHV9LDh3uYDz1QZ3hzsWYXLraHJWZ'],
  ] as const;
  for (const [key, variant, count, address] of expected) {
    const raw = samples[key],
      tx = decode(raw);
    const routes = marketRoutes(tx);
    assert.equal(routes.length, 1, key);
    const [r] = routes;
    assert.equal(r.legs.length, count, key);
    assert.deepEqual(r.warnings, []);
    assert.ok(r.inputs.length && r.receipts.length);
    for (const leg of r.legs) assert.equal(jupiterComparison(tx, leg), 'exact', key);
    const leg = r.legs.find((l) => l.action.poolSwap.jupiterEvent?.variant === variant)!;
    const fill = leg.action.poolSwap;
    if (variant === 'JupiterLendRedeem' || variant === 'HyloRouterV2') {
      assert.equal(fill.pool, null);
      assert.equal(fill.settlement?.address, address);
      assert.equal(
        fill.settlement?.kind,
        variant === 'JupiterLendRedeem' ? 'lend-redeem' : 'hylo-exchange',
      );
      assert.equal(leg.input.kind, variant === 'JupiterLendRedeem' ? 'burn' : 'transfer');
      assert.equal(leg.output.kind, 'transfer');
      assert.equal(leg.output.amount, variant === 'JupiterLendRedeem' ? '23355255' : '10001873188');
      assert.ok(!fill.inferred);
    } else {
      assert.equal(fill.pool, address);
      assert.equal(fill.inferred, true);
    }
    // Re-open a snapshot without the newly supported leg. Keep accounting
    // event identities and recover Jupiter evidence on every existing leg.
    const before = structuredClone(tx.events);
    const fills = structuredClone(r.legs.map((l) => l.action.poolSwap));
    tx.actions = tx.actions.filter((a) => a.id !== leg.action.id);
    for (const a of tx.actions) if (a.poolSwap) delete a.poolSwap.jupiterEvent;
    tx.poolDecoderVersion = 0;
    upgradePoolSwaps(tx, raw, registry);
    assert.deepEqual(tx.events, before);
    assert.deepEqual(
      marketRoutes(tx)[0].legs.map((l) => l.action.poolSwap),
      fills,
    );
  }
});

test('A mismatched protocol call, vault, authority or atomic amount cannot prove a fill', () => {
  function reject(key: string, index: number, path: number, change: (ix: any) => void) {
    const raw = structuredClone(samples[key]);
    const calls = raw.meta.innerInstructions.find((g: any) => g.index === index).instructions;
    change(calls[path]);
    assert.ok(
      !marketRoutes(decode(raw))
        .flatMap((r) => r.legs)
        .some((l) =>
          ['BinaryFi', 'Obsidian', 'Jupiter Lend', 'Hylo Exchange'].includes(l.action.protocol),
        ),
      key,
    );
  }
  function flip(i: number) {
    return (ix: any) => {
      const b = bs58.decode(ix.data);
      b[i] ^= 1;
      ix.data = bs58.encode(b);
    };
  }
  reject('jivoFx6M', 1, 0, flip(1));
  reject('5eb3Q1cr', 3, 0, (ix) => {
    ix.accounts[4] = ix.accounts[5];
  });
  reject('4eGbBWuG', 5, 3, (ix) => {
    ix.parsed.info.authority = ix.parsed.info.destination;
  });
  reject('2L81YET2', 2, 1, flip(8));
  reject('2L81YET2', 2, 3, flip(8));
  reject('2L81YET2', 2, 3, flip(104));
  reject('22WKiYx7', 1, 9, flip(8));
  reject('22WKiYx7', 1, 10, (ix) => {
    ix.accounts[11] = ix.accounts[12];
  });
  reject('22WKiYx7', 1, 13, (ix) => {
    ix.parsed.info.mintAuthority = ix.parsed.info.account;
  });
});

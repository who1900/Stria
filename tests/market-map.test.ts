import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalize } from '../packages/core/normalize.js';
import { marketFocus, historyAddress } from '../packages/core/market-focus.js';
import { marketRoutes } from '../packages/core/market-route.js';
import { marketMint } from '../packages/core/market-replay.js';
import { WSOL } from '../packages/core/types.js';
import { poolMap } from '../apps/web/src/market-map.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
function fixture(name: string) {
  return normalize(
    JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8')),
    registry.programs,
    registry.tips,
  );
}

test('The focused Jupiter map has two funded branches and one settlement, with the fee still in evidence', () => {
  const tx = fixture('jupiter-merge');
  const before = JSON.stringify(tx);
  const focus = marketFocus(tx)!;
  assert.ok(focus.multiple);
  const ids = new Set(focus.ids);
  assert.deepEqual(
    tx.events.filter((e) => ids.has(e.id)).map((e) => e.path),
    ['2.1', '2.2', '2.4', '2.5', '2.12', '2.13'],
  );
  const map = poolMap(tx, ids)!;
  const [orca, meteora, pump] = map.legs;
  assert.equal(
    map.side(orca.output, 'target', 'owner'),
    map.side(meteora.output, 'target', 'owner'),
  );
  assert.equal(map.side(pump.input, 'source', 'owner'), orca.output.target);
  assert.equal(map.side(pump.input, 'target', 'owner'), pump.action.id);
  assert.ok(pump.action.poolSwap.fees?.includes(tx.events.find((e) => e.path === '2.14')!.id));
  assert.equal(historyAddress(pump.output), pump.output.target);
  assert.equal(JSON.stringify(tx), before);
  ids.delete(orca.input.id);
  assert.equal(poolMap(tx, ids), undefined);
});

test('A missing venue never triggers a misleading complete focused map', () => {
  const tx = fixture('jupiter-merge');
  delete tx.actions.find((a) => a.path === '2.3')!.poolSwap;
  assert.ok(marketRoutes(tx)[0].warnings.length);
  assert.equal(marketFocus(tx), undefined);
});

test('A native curve uses the wrapped market identifier only for pricing', () => {
  const tx = fixture('venue-curve');
  const curve = marketRoutes(tx)
    .flatMap((r) => r.legs)
    .find((l) => l.action.protocol === 'Pump.fun')!;
  assert.equal(curve.input.asset.mint, 'SOL');
  assert.equal(marketMint(curve.input.asset.mint), WSOL);
  assert.equal(marketMint(curve.output.asset.mint), curve.output.asset.mint);
  assert.equal(curve.input.asset.mint, 'SOL');
});

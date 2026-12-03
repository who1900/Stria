import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { marketRoutes } from '../packages/core/market-route.js';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const registry = read('data/registry.json');
const parse = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('Zero-sized Manifest split proves no fill, with the only credit on another trader account', () => {
  const tx = parse(read('tests/fixtures/jupiter-empty.json'));
  const [route] = marketRoutes(tx);
  assert.deepEqual(route.warnings, []);
  assert.equal(route.legs.length, 1);
  assert.equal(route.router?.zeroExecutions?.[0].report, '3.7');
  assert.equal(route.alternateReceipt, true);
  assert.deepEqual(
    route.receipts.map((e) => [e.path, e.amount]),
    [['3.2', '52115790']],
  );
  assert.notEqual(route.receipts[0].target, route.router?.accounts.destinationTokenAccount);
  for (const mutate of ['balance', 'owner', 'extra']) {
    const copy = structuredClone(tx),
      e = copy.events.find((x) => x.path === '3.2')!;
    if (mutate === 'balance')
      copy.balances.find((b) => b.account === e.target && b.asset.id === e.asset.id)!.post = '0';
    if (mutate === 'owner') e.targetOwner = e.sourceOwner;
    if (mutate === 'extra') copy.events.push({ ...e, id: 'unrelated' });
    assert.equal(marketRoutes(copy)[0].receipts.length, 0, mutate);
  }
});

test('A planned split alone, zero destination or mismatched event never proves an empty book fill', () => {
  for (const change of ['missing', 'amount', 'vault', 'book', 'report', 'depth']) {
    const raw = read('tests/fixtures/jupiter-empty.json');
    const ix = raw.meta.innerInstructions.find((g: any) => g.index === 3).instructions;
    if (change === 'missing') ix.splice(5, 1);
    if (change === 'amount') ix[5].parsed.info.amount = '1';
    if (change === 'vault') ix[4].accounts[6] = ix[4].accounts[7];
    if (change === 'depth') ix[5].stackHeight++;
    if (change === 'book' || change === 'report') {
      const row = ix[change === 'book' ? 4 : 7],
        bytes = bs58.decode(row.data);
      bytes[change === 'book' ? 1 : bytes.length - 1] ^= 1;
      row.data = bs58.encode(bytes);
    }
    const [route] = marketRoutes(parse(raw));
    assert.equal(route.router?.zeroExecutions, undefined, change);
    assert.ok(route.warnings.length, change);
    assert.equal(route.receipts.length, 0, change);
  }
});

test('A verified host rebate reconciles the round trip but is never swap proceeds', () => {
  const tx = parse(read('tests/fixtures/jupiter-rebate.json'));
  const route = marketRoutes(tx).find((r) => r.circularSettlement)!;
  assert.deepEqual(
    route.inputs.map((e) => e.amount),
    ['153936510'],
  );
  assert.deepEqual(
    route.receipts.map((e) => e.amount),
    ['153940882'],
  );
  assert.deepEqual(
    route.rebates?.map((e) => e.amount),
    ['6193'],
  );
  for (const leg of route.legs) delete leg.action.poolSwap.hostRebate;
  assert.ok(!marketRoutes(tx).some((r) => r.circularSettlement));
});

test('Saved evidence replay adds batch items once and preserves existing transfer references', () => {
  const raw = read('tests/fixtures/flint.json'),
    tx = parse(raw);
  const before = tx.events.filter((e) => e.batchIndex == null);
  tx.events = before;
  tx.poolDecoderVersion = 7;
  tx.warnings.push('Unexplained USDC delta 9881932 on missing');
  upgradePoolSwaps(tx, raw, registry);
  for (const e of before)
    assert.deepEqual(
      tx.events.find((x) => x.id === e.id),
      e,
    );
  assert.equal(tx.events.length, before.length + 2);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained')));
  const once = JSON.stringify(tx);
  upgradePoolSwaps(tx, raw, registry);
  assert.equal(JSON.stringify(tx), once);
});

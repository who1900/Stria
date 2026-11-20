import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize } from '../packages/core/normalize.js';
import { saleAlerts, saleOutflows } from '../packages/core/sale-alerts.js';
import { defaults, type Snapshot } from '../packages/core/types.js';
const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
function snapshot(sample: string): Snapshot {
  const raw: any[] = JSON.parse(readFileSync('tests/fixtures/sale-' + sample + '.json', 'utf8'));
  const transactions = raw.map((r) => normalize(r, registry.programs, registry.tips));
  return {
    schemaVersion: 1,
    id: 'test',
    title: '',
    createdAt: '',
    revision: 1,
    network: 'mainnet-beta',
    model: 'LIFO',
    rootEventId: null,
    rootAmount: '0',
    days: 7,
    transactions,
    coverage: [],
    labels: [],
    comments: [],
    prices: [],
    groups: [],
    view: defaults,
    cutoffSlot: Math.max(...transactions.map((t) => t.slot)),
  };
}
test('RICH creator identity, Raydium exchange and native payment are independently identifiable', () => {
  const s = snapshot('creator');
  const [a] = saleAlerts(s);
  assert.ok(a.creator);
  assert.equal(a.sold.amount, '33424121000000');
  assert.equal(a.received.amount, '138665365114');
  const payment = saleOutflows(s, a).find((x) => x.event.amount === '88000000000');
  assert.equal(payment?.event.target, '7s3v1jP9o1qZgovd4i9QfKej7is4cLV3uSbqKCNZN9rh');
  assert.deepEqual(payment?.amounts, ['88000000000', '87546908850', '87713108267']);
  assert.equal(
    saleAlerts({
      ...s,
      transactions: s.transactions.filter((t) => t.signature !== a.creator!.signature),
    }).length,
    0,
  );
});
test('CASH requires prior supply, actual mint credit and executed USDC swap', () => {
  const s = snapshot('cash');
  const [a] = saleAlerts(s);
  assert.ok(a.issuance.length);
  assert.equal(a.received.amount, '17041006502517');
  assert.equal(a.issuance[0].event.amount, '2000000000000000');
  assert.deepEqual(a.issuance[0].amounts, Array(3).fill('986253434959718'));
  assert.equal(
    saleAlerts({
      ...s,
      transactions: s.transactions.filter((t) => t.signature !== a.issuance[0].priorSignature),
    }).length,
    0,
  );
  assert.equal(
    saleAlerts({
      ...s,
      transactions: s.transactions.map((t) => (t === a.tx ? { ...t, failed: true } : t)),
    }).length,
    0,
  );
  assert.equal(
    saleAlerts({
      ...s,
      transactions: s.transactions.map((t) =>
        t.signature === a.issuance[0].event.signature
          ? { ...t, initializedMints: [a.sold.asset.mint] }
          : t,
      ),
    }).length,
    0,
  );
});
test('SILV issuance can reach a sale through distinct token accounts in strictly ordered transactions', () => {
  const s = snapshot('silv-route');
  const parsed = fixtureJson('sale-silv-parsed');
  const raw = fixtureJson('sale-silv-route');
  s.transactions = s.transactions.map((t, i) =>
    t.signature === parsed.signature
      ? normalize(raw[i], registry.programs, registry.tips, 'Solana RPC', parsed)
      : t,
  );
  const sale = saleAlerts(s).find(
    (a) => a.action.program.startsWith('JUP') && a.sold.amount === '100000000',
  );
  assert.ok(sale);
  const lot = sale.issuance[0];
  assert.ok(lot);
  assert.equal(lot.event.amount, '92879260000');
  assert.deepEqual(
    lot.hops.map((h) => h.event.amount),
    ['3870000000', '150000000', '843486994'],
  );
  assert.notEqual(lot.event.targetOwner, sale.owner);
  assert.equal(lot.hops.at(-1)?.event.target, sale.sold.source);
  assert.equal(sale.received.amount, '42618065481');
  assert.ok(
    saleOutflows(s, sale, lot.proceeds).some(
      (o) => o.event.amount === '1923499990840' && o.amounts.some((n) => BigInt(n) > 0n),
    ),
  );
  const bridge = lot.hops[1].event;
  assert.equal(
    saleAlerts({
      ...s,
      transactions: s.transactions.filter((t) => t.signature !== bridge.signature),
    }).length,
    0,
  );
  const late = s.transactions.map((t) =>
    t.signature === bridge.signature
      ? {
          ...t,
          slot: sale.tx.slot + 1,
          events: t.events.map((e) => ({ ...e, slot: sale.tx.slot + 1 })),
        }
      : t,
  );
  assert.equal(saleAlerts({ ...s, transactions: late }).length, 0);
});
function fixtureJson(name: string) {
  return JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8'));
}

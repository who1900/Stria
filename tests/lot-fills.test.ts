import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { verifyLotFills } from '../packages/core/lot-fills.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const { transactions: cases, headers } = JSON.parse(
  readFileSync('tests/fixtures/lot-fills.json', 'utf8'),
);
function sample(i: number) {
  const raw = structuredClone(cases[i]);
  const tx = normalize(raw, registry.programs, registry.tips);
  const leg = marketRoutes(tx)[0].legs.find((l) =>
    ['Phoenix', 'Archer'].includes(l.action.protocol),
  )!;
  return { raw, tx, leg };
}

test('Jupiter budgets reconcile to whole venue lots on first and intermediate hops, with no refund transfer', () => {
  const expected = [
    ['32803800', '32803000', '800', '32803', 'input', '1000', undefined],
    ['8663200', '8663000', '200', '8663', 'input', '1000', undefined],
    ['174823455', '174822550', '905', '175', 'output', '1000000', '998986'],
  ];
  expected.forEach((values, i) => {
    const { tx, leg } = sample(i);
    const fill = leg.action.poolSwap.lotFill;
    assert.ok(fill, tx.signature);
    assert.deepEqual(
      [
        fill.budget,
        leg.input.amount,
        fill.remainder,
        fill.lots,
        fill.lotAsset,
        fill.lotAmount,
        fill.costPerLot,
      ],
      values,
    );
    assert.equal(fill.spent, leg.input.amount);
    assert.equal(jupiterComparison(tx, leg), 'lot-budget');
    // Independent cross-check against later finalized market headers. Neither
    // header participates in historical decoding. Phoenix MarketHeader
    // (src/program/accounts.rs), Archer MarketStateHeader (src/onchain/market_state.rs).
    const header = headers[leg.action.poolSwap.pool!];
    assert.equal(header.owner, leg.action.program);
    const data = Buffer.from(header.data[0], 'base64'),
      bid = leg.action.protocol === 'Archer';
    const mintOffset = bid ? 40 : 48;
    assert.equal(
      bs58.encode(data.subarray(mintOffset, mintOffset + 32)),
      (bid ? leg.output : leg.input).asset.mint,
    );
    assert.equal(data.readBigUInt64LE(bid ? 200 : 112), BigInt(fill.lotAmount));
    assert.equal(
      tx.events.filter((e) => e.source === leg.input.source && e.asset.id === leg.input.asset.id)
        .length,
      1,
    );
    assert.equal(
      tx.events.some((e) => e.target === leg.input.source && e.amount === fill.remainder),
      false,
    );
    if (i === 2) assert.equal(leg.action.poolSwap.inferred, true);
  });
});

test('A small residual without matching funding, account reconciliation or complete Phoenix events stays unexplained', () => {
  for (const mutation of ['budget', 'balance', 'filled', 'truncated', 'authority']) {
    const { raw, tx, leg } = sample(0);
    const log = raw.meta.innerInstructions.find((g: any) => g.index === 3).instructions[8];
    if (mutation === 'budget') leg.action.poolSwap.jupiterEvent!.inputAmount = '32803801';
    if (mutation === 'balance')
      tx.balances.find(
        (b) => b.account === leg.input.source && b.asset.id === leg.input.asset.id,
      )!.post = '11858';
    if (mutation === 'authority') log.accounts[0] = leg.input.source;
    const bytes = bs58.decode(log.data);
    if (mutation === 'filled') bytes[93 + 51] ^= 1;
    log.data = bs58.encode(mutation === 'truncated' ? bytes.subarray(0, -1) : bytes);
    verifyLotFills(tx, raw);
    assert.equal(leg.action.poolSwap.lotFill, undefined, mutation);
    assert.equal(jupiterComparison(tx, leg), 'different-amounts');
  }
});

test('Archer requires its own completed log frame and exact execution amounts', () => {
  for (const mutation of ['nested', 'debit', 'market', 'missing']) {
    const { raw, tx, leg } = sample(2);
    const logs: string[] = raw.meta.logMessages;
    const i = logs.findIndex((line) => line.startsWith('Program data: O8xy'));
    const bytes = Buffer.from(logs[i].slice(14), 'base64');
    if (mutation === 'debit') bytes[153] ^= 1;
    if (mutation === 'market') bytes[40] ^= 1;
    logs[i] = 'Program data: ' + bytes.toString('base64');
    if (mutation === 'nested')
      logs.splice(i, 1, 'Program Other invoke [3]', logs[i], 'Program Other success');
    if (mutation === 'missing') logs.splice(i + 1);
    verifyLotFills(tx, raw);
    assert.equal(leg.action.poolSwap.lotFill, undefined, mutation);
    assert.equal(jupiterComparison(tx, leg), 'different-amounts');
  }
});

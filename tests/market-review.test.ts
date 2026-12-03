import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { calculate } from '../packages/core/trace.js';
import { reviewRoute } from '../packages/core/market-review.js';
import {
  executionAmounts,
  jupiterComparison,
  linkedReceipts,
  marketRoutes,
} from '../packages/core/market-route.js';
import { normalize, applyTransferFees } from '../packages/core/normalize.js';
import { auditLedger } from '../scripts/jupiter-ledger.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const fixture = (name: string) => read('tests/fixtures/' + name + '.json');
function inspect(raw: any) {
  const tx = normalize(raw, registry.programs, registry.tips);
  const [route] = marketRoutes(tx);
  return { tx, route, review: reviewRoute(tx, route) };
}

test('A round trip reconciles an external debit without counting it as a fee or swap proceeds', () => {
  const raw = fixture('cycle-external');
  const { tx, route, review } = inspect(raw);
  assert.deepEqual(auditLedger(raw, tx.events), { pairs: 42, temporaryPairs: 0, differences: [] });
  assert.ok(review.pathComplete && review.matched && review.qualified);
  assert.match(review.details.join(' '), /inferred/i);
  assert.equal(route.circularSettlement, true);
  const [input] = route.inputs,
    [receipt] = linkedReceipts(route),
    [payment] = route.outsideSettlement!;
  assert.deepEqual([input.path, input.amount], ['3.1', '1322034230']);
  assert.deepEqual([receipt.path, receipt.amount], ['3.6', '1322304620']);
  assert.deepEqual([payment.path, payment.amount], ['4.0', '151418']);
  assert.equal(receipt.target, input.source);
  assert.equal(payment.source, receipt.target);
  assert.deepEqual(linkedReceipts(route), [receipt]);
  assert.equal(route.rebates?.length ?? 0, 0);
  const account = tx.balances.find(
    (b) => b.account === input.source && b.asset.id === input.asset.id,
  )!;
  assert.equal(BigInt(receipt.amount) - BigInt(input.amount), 270390n);
  assert.equal(BigInt(account.post) - BigInt(account.pre), 118972n);

  // An unexplained owner change cannot provide the same proof even if the
  // transaction-wide net amounts still agree.
  payment.sourceOwner = payment.targetOwner;
  assert.deepEqual(auditLedger(raw, tx.events).differences, []);
  const [changed] = marketRoutes(tx);
  assert.ok(!changed.circularSettlement);
  assert.equal(reviewRoute(tx, changed).matched, false);
});

test('DLMM Pro rebate is separate from the linked final credit even when both land in the same account', () => {
  const raw = fixture('pro-rebate');
  const { tx, route, review } = inspect(raw);
  assert.deepEqual(auditLedger(raw, tx.events), { pairs: 53, temporaryPairs: 0, differences: [] });
  assert.ok(review.pathComplete && review.matched);
  const rebate = tx.events.find((e) => e.path === '2.2')!;
  assert.equal(rebate.amount, '160');
  assert.equal(route.legs[0].action.poolSwap.hostRebate, rebate.id);
  const linked = linkedReceipts(route);
  assert.deepEqual(
    linked.map((e) => [e.path, e.amount]),
    [['2.11', '20002200']],
  );
  assert.equal(linked[0].target, rebate.target);
});

test('Missing rebate proof leaves an incomplete route and cannot promote a destination-only payment', () => {
  for (const change of ['amount', 'pool', 'authority', 'depth', 'trailing']) {
    const raw = fixture('pro-rebate');
    const event = raw.meta.innerInstructions[0].instructions[4];
    const bytes = bs58.decode(event.data);
    if (change === 'amount' || change === 'pool') {
      bytes[change === 'amount' ? 153 : 16] ^= 1;
      event.data = bs58.encode(bytes);
    }
    if (change === 'authority') event.accounts[0] = event.programId;
    if (change === 'depth') event.stackHeight++;
    if (change === 'trailing') event.data = bs58.encode([...bytes, 0]);
    const { tx, route, review } = inspect(raw);
    assert.deepEqual(auditLedger(raw, tx.events).differences, [], change);
    assert.ok(!route.legs[0].action.poolSwap.hostRebate, change);
    assert.equal(review.matched, false, change);
    assert.equal(review.pathComplete, false, change);
    assert.deepEqual(
      linkedReceipts(route).map((e) => e.path),
      ['2.11'],
      change,
    );
  }
});

test('Review checks live balances independently of cached warnings and preserves separate amount evidence', () => {
  for (const name of ['cycle-external', 'pro-rebate']) {
    const raw = fixture(name);
    const { tx, route } = inspect(raw);
    const receipt = linkedReceipts(route)[0];
    const balance = tx.balances.find(
      (b) => b.account === receipt.target && b.asset.id === receipt.asset.id,
    )!;
    balance.post = String(BigInt(balance.post) + 1n);
    tx.warnings = [];
    const review = reviewRoute(tx, route);
    assert.equal(review.matched, false);
    assert.deepEqual(review.unmatched, []);
    assert.ok(review.balances.some((w) => w.includes(receipt.target)));
    // The independent ledger still reads the unaltered RPC record.
    assert.deepEqual(auditLedger(raw, tx.events).differences, []);
    const index = raw.transaction.message.accountKeys.findIndex(
      (k: any) => k.pubkey === receipt.target,
    );
    raw.meta.postTokenBalances.find((b: any) => b.accountIndex === index).uiTokenAmount.amount =
      balance.post;
    assert.deepEqual(auditLedger(raw, tx.events).differences, [
      [receipt.target + '/' + receipt.asset.mint, '1'],
    ]);
    tx.balances = [];
    assert.ok(!reviewRoute(tx, route).matched);
  }
});

test('A complete funded path can have unverified amounts, or a matched result with explicit qualifications', () => {
  const { tx, route } = inspect(fixture('pro-rebate'));
  const first = route.legs[0].action;
  first.poolSwap.jupiterEvent!.outputAmount = '1';
  const review = reviewRoute(tx, route);
  assert.equal(review.pathComplete, true);
  assert.equal(review.matched, false);
  assert.deepEqual(review.unmatched, [first.path]);
  assert.deepEqual(review.balances, []);
  const multi = inspect(fixture('jupiter-multi-fill'));
  assert.equal(multi.route.legs.length, 4);
  assert.equal(multi.review.steps, 3);
  assert.ok(multi.review.matched && multi.review.qualified);
  const zero = inspect(fixture('jupiter-empty'));
  assert.equal(zero.review.zero, 1);
  assert.ok(zero.review.matched);
  const partial = inspect(fixture('jupiter-extended-plan'));
  assert.ok(partial.review.qualified && partial.review.matched);
});

test('An absent nonzero receipt balance blocks a match even if cached warnings are clear', () => {
  const { tx, route } = inspect(fixture('pro-rebate'));
  const e = linkedReceipts(route)[0];
  tx.balances = tx.balances.filter((b) => b.account !== e.target || b.asset.id !== e.asset.id);
  assert.match(reviewRoute(tx, route).balances.join(' '), /Missing balance snapshot/);
  assert.equal(reviewRoute(tx, route).matched, false);
});

test('Token-2022 charges on the trade and its fee both count towards the Pump input budget', () => {
  const raw = fixture('pump-withheld'),
    { tx } = inspect(raw);
  applyTransferFees(tx, fixture('pump-withheld-fees'));
  const route = marketRoutes(tx)[0],
    leg = route.legs[1];
  assert.equal(executionAmounts(tx, leg).debit, 423263n);
  assert.equal(jupiterComparison(tx, leg), 'input-limit');
  assert.ok(reviewRoute(tx, route).matched);
  assert.deepEqual(auditLedger(raw, tx.events).differences, []);
  leg.action.args.spendable_quote_in = '423265';
  assert.equal(jupiterComparison(tx, leg), 'different-amounts');
});

test('A zero allocation can name a different output mint only on a verified parallel split', () => {
  const { tx, route, review } = inspect(fixture('zero-alternate'));
  assert.ok(review.matched && route.alternateReceipt);
  assert.equal(route.receipts[0].amount, '31468134');
  assert.notEqual(route.receipts[0].asset.mint, route.router!.accounts.destinationMint);
  const plan = route.router!.args.route_plan as { bps: string }[];
  plan[1].bps = '1';
  assert.deepEqual(marketRoutes(tx)[0].receipts, []);
});

test('Hylo conversion requires the exact burn, mint, fee and matching program event', () => {
  const raw = fixture('hylo-convert'),
    { tx, route, review } = inspect(raw);
  assert.ok(review.matched);
  assert.equal(route.legs[2].input.kind, 'burn');
  assert.equal(route.legs[2].output.kind, 'mint');
  assert.equal(executionAmounts(tx, route.legs[2]).debit, 1227833n);
  assert.deepEqual(auditLedger(raw, tx.events).differences, []);
  for (const change of ['event', 'mint', 'authority', 'depth']) {
    const copy = structuredClone(raw),
      ix = copy.meta.innerInstructions[0].instructions;
    if (change === 'event') {
      const b = bs58.decode(ix[12].data);
      b[75] ^= 1;
      ix[12].data = bs58.encode(b);
    }
    if (change === 'mint') ix[11].parsed.info.amount = '1';
    if (change === 'authority') ix[10].parsed.info.authority = ix[10].programId;
    if (change === 'depth') ix[9].stackHeight++;
    assert.equal(inspect(copy).review.matched, false, change);
  }
});

test('All three models consume the debit once, preserve separate receipts and leave no tracked lot at the venue', () => {
  for (const name of ['zero-alternate', 'cycle-external', 'jupiter-multi-venue', 'pro-rebate']) {
    const { tx, route } = inspect(fixture(name)),
      input = route.inputs[0];
    for (const model of ['FIFO', 'LIFO', 'HAIRCUT'] as const) {
      const result = calculate({
        transactions: [tx],
        model,
        rootEventId: input.id,
        rootAmount: input.amount,
        days: 7,
        coverage: [],
      });
      assert.equal(result.allocations[input.id].swapInput, true, name);
      for (const output of route.receipts)
        assert.equal(result.allocations[output.id].amount, output.amount, name);
      assert.ok(!result.balances.some((b) => b.account === input.target && BigInt(b.tracked) > 0n));
      if (name === 'jupiter-multi-venue')
        assert.match(result.allocations[route.receipts[0].id].reason ?? '', /mixed/);
    }
  }
});
test('An unresolved conversion blocks the vault and marks the unlinked credit uncertain. Selecting that credit starts an independent trace', () => {
  const { tx, route } = inspect(fixture('zero-alternate')),
    input = route.inputs[0],
    output = route.receipts[0];
  tx.balances.find((b) => b.account === input.target && b.asset.mint === input.asset.mint)!.post =
    '1';
  const trace = (e: typeof input) =>
    calculate({
      transactions: [tx],
      model: 'FIFO',
      rootEventId: e.id,
      rootAmount: e.amount,
      days: 7,
      coverage: [],
    });
  const r = trace(input);
  assert.equal(r.allocations[output.id].status, 'uncertain');
  assert.equal(r.allocations[output.id].amount, '0');
  assert.equal(r.allocations[output.id].unavailable, true);
  assert.ok(!r.balances.some((b) => b.account === input.target && BigInt(b.tracked) > 0n));
  assert.equal(trace(output).allocations[output.id].amount, output.amount);
});

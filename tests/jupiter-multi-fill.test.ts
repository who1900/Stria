import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { verifyJupiter } from '../packages/core/jupiter-evidence.js';
import {
  marketRoutes,
  positiveStepPaths,
  jupiterComparison,
} from '../packages/core/market-route.js';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { reviewRoute } from '../packages/core/market-review.js';
import { auditLedger } from '../scripts/jupiter-ledger.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const raw = read('tests/fixtures/jupiter-multi-fill.json');
const mixed = read('tests/fixtures/jupiter-multi-venue.json');
const decode = () => normalize(raw, registry.programs, registry.tips);

test('One DynamicV2 event reconciles two distinct venue CPIs without claiming individual execution reports', () => {
  const tx = normalize(mixed, registry.programs, registry.tips);
  const [route] = marketRoutes(tx);
  const [, a, b] = route.legs;
  assert.deepEqual(
    route.legs.map((l) => jupiterComparison(tx, l)),
    ['exact', 'aggregate', 'aggregate'],
  );
  assert.notEqual(a.action.program, b.action.program);
  assert.deepEqual([a.input.amount, b.input.amount], ['175040096', '124840145']);
  assert.deepEqual([a.output.amount, b.output.amount], ['2558527841', '1824675641']);
  const report = a.action.poolSwap.aggregateEvent!;
  assert.deepEqual(report, b.action.poolSwap.aggregateEvent);
  assert.deepEqual(report.paths, ['1.3', '1.6']);
  assert.equal(report.reportedProgram, b.action.program);
  assert.equal(report.stepIndex, 1);
  assert.equal(report.inputAmount, '299880241');
  assert.equal(report.outputAmount, '4383203482');
  assert.equal(positiveStepPaths(route.legs).size, 2);
  const review = reviewRoute(tx, route);
  assert.ok(review.matched && review.qualified);
  assert.match(review.details.join(' '), /inferred/i);
  assert.deepEqual(auditLedger(mixed, tx.events).differences, []);
  const saved = structuredClone(tx);
  upgradePoolSwaps(saved, mixed, registry);
  assert.deepEqual(saved.actions, tx.actions);
  assert.deepEqual(saved.events, tx.events);
});

test('An exact total alone cannot prove a split with the wrong reported venue or a missing planned candidate', () => {
  for (const change of ['venue', 'candidate']) {
    const copy = structuredClone(mixed),
      tx = normalize(copy, registry.programs, registry.tips);
    const [, a, b] = marketRoutes(tx)[0].legs;
    if (change === 'venue') {
      const ix = copy.meta.innerInstructions.find((g: any) => g.index === 1).instructions[9];
      const bytes = bs58.decode(ix.data);
      // Last field of the final SwapEventV2 entry is the reported program.
      assert.equal(bs58.encode(bytes.slice(-32)), b.action.program);
      bytes.set(bs58.decode(a.action.program), bytes.length - 32);
      ix.data = bs58.encode(bytes);
    } else {
      const ix = copy.transaction.message.instructions[1],
        bytes = bs58.decode(ix.data);
      // Replace GoonFiV4 with a second BisonFiMarketBackedV3, both one bool.
      assert.equal(bytes[45], 20);
      bytes[45] = 21;
      ix.data = bs58.encode(bytes);
    }
    verifyJupiter(tx, copy);
    const [route] = marketRoutes(tx);
    assert.ok(route.router?.args.jupiterSchema);
    assert.equal(positiveStepPaths(route.legs).size, 3, change);
    assert.ok(!reviewRoute(tx, route).matched, change);
    assert.ok(
      route.legs.every((l) => !l.action.poolSwap.aggregateEvent),
      change,
    );
  }
});

test('Saved split evidence rechecks distinct candidates, the reporting program and the actual router step', () => {
  const tx = decode(),
    [route] = marketRoutes(tx);
  const a = route.legs[0],
    report = a.action.poolSwap.aggregateEvent!;
  const plan = route.router!.args.route_plan as {
    swap: { fields: [{ candidate_swap: { variant: string } }[]] };
  }[];
  report.stepIndex = 1;
  assert.equal(jupiterComparison(tx, a), 'different-amounts');
  report.stepIndex = 0;
  report.reportedProgram = 'unrelated';
  assert.equal(jupiterComparison(tx, a), 'different-amounts');
  report.reportedProgram = a.action.program;
  assert.equal(jupiterComparison(tx, a), 'aggregate');
  plan[0].swap.fields[0][1].candidate_swap.variant = 'Whirlpool';
  assert.equal(jupiterComparison(tx, a), 'different-amounts');
});

test('Dynamic split preserves both pool fills and validates only their combined Jupiter report', () => {
  const tx = decode(),
    [route] = marketRoutes(tx);
  const [a, b] = route.legs;
  assert.deepEqual(route.warnings, []);
  assert.equal(route.legs.length, 4);
  assert.equal(positiveStepPaths(route.legs).size, 3);
  assert.notEqual(a.action.poolSwap.pool, b.action.poolSwap.pool);
  assert.deepEqual([a.input.amount, b.input.amount], ['1338250225', '1672812781']);
  assert.deepEqual([a.output.amount, b.output.amount], ['19774026427', '24715667248']);
  const report = a.action.poolSwap.aggregateEvent!;
  assert.deepEqual(report.paths, ['3.0', '3.3']);
  assert.equal(report.inputAmount, '3011063006');
  assert.equal(report.outputAmount, '44489693675');
  assert.equal(report.path, '3.19');
  assert.deepEqual(b.action.poolSwap.aggregateEvent, report);
  assert.equal(a.action.poolSwap.jupiterEvent, undefined);
  assert.equal(b.action.poolSwap.jupiterEvent, undefined);
  assert.deepEqual(
    route.legs.map((l) => jupiterComparison(tx, l)),
    ['aggregate', 'aggregate', 'exact', 'fees'],
  );
  assert.ok(route.legs.every((l) => l.receipts.length));
  const saved = structuredClone(tx);
  for (const a of saved.actions) if (a.poolSwap) delete a.poolSwap.aggregateEvent;
  for (let i = 0; i < 2; i++) {
    upgradePoolSwaps(saved, raw, registry);
    assert.deepEqual(saved.actions, tx.actions);
    assert.deepEqual(saved.events, tx.events);
  }
});

test('No grouped match survives changed accounts, amounts, extra transfers, call gaps or stale evidence', () => {
  for (const change of [
    'debit',
    'credit',
    'extra',
    'gap',
    'mint',
    'source',
    'destination',
    'program',
    'missing',
  ]) {
    const tx = decode(),
      [a, b] = marketRoutes(tx)[0].legs;
    if (change === 'debit') b.input.amount = '1';
    if (change === 'credit') a.output.amount = '1';
    if (change === 'extra') tx.events.push({ ...b.input, id: 'extra-debit' });
    if (change === 'gap') tx.actions.find((x) => x.id === a.action.id)!.innerEnd = 2;
    if (change === 'mint') b.input.asset = b.output.asset;
    if (change === 'source') b.input.source = b.output.source;
    if (change === 'destination') b.output.target = b.input.target;
    if (change === 'program') tx.actions.find((x) => x.id === b.action.id)!.program = 'unrelated';
    if (change === 'missing') tx.actions = tx.actions.filter((x) => x.id !== b.action.id);
    assert.equal(jupiterComparison(tx, a), 'different-amounts', change);
    verifyJupiter(tx, raw);
    assert.ok(
      tx.actions.every((x) => !x.poolSwap?.aggregateEvent),
      change,
    );
  }
});

test('Wrong report totals, an unknown plan or an early event keep the four physical executions ungrouped', () => {
  for (const change of ['debit', 'credit', 'plan', 'limit', 'early', 'authority']) {
    const copy = structuredClone(raw),
      tx = decode();
    const calls = copy.meta.innerInstructions.find((g: any) => g.index === 3).instructions;
    const event = calls[19];
    if (change === 'debit' || change === 'credit') {
      const bytes = bs58.decode(event.data);
      bytes[20 + (change === 'debit' ? 32 : 72)] ^= 1;
      event.data = bs58.encode(bytes);
    }
    if (change === 'plan') {
      const ix = copy.transaction.message.instructions[3];
      ix.data = bs58.encode([...bs58.decode(ix.data), 0]);
    }
    if (change === 'limit') {
      const ix = copy.transaction.message.instructions[3];
      const bytes = bs58.decode(ix.data);
      // DynamicV2.max_split_candidates follows both candidate entries.
      assert.equal(bytes[50], 4);
      bytes[50] = 1;
      ix.data = bs58.encode(bytes);
    }
    if (change === 'early') calls.splice(3, 0, ...calls.splice(19, 1));
    if (change === 'authority') event.accounts[0] = event.programId;
    verifyJupiter(tx, copy);
    const [route] = marketRoutes(tx);
    if (change === 'plan') assert.equal(route.router?.args.jupiterSchema, undefined);
    assert.equal(positiveStepPaths(route.legs).size, 4, change);
    assert.ok(route.warnings.length, change);
    assert.ok(
      route.legs.every((l) => jupiterComparison(tx, l) === 'absent'),
      change,
    );
  }
});

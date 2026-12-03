// Offline. From repository root run tsx scripts/check-jupiter-coverage.ts CAPTURE_DIR [PREVIOUS_JSON] [FEE_SCHEDULES_JSON] [EXCLUDE_REPORT ...].
// CAPTURE_DIR contains numbered Jupiter*.json arrays of jsonParsed mainnet transactions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import bs58 from 'bs58';
import { auditLedger } from './jupiter-ledger.js';
import { normalize, applyTransferFees } from '../packages/core/normalize.js';
import {
  marketRoutes,
  positiveStepPaths,
  jupiterComparison,
  type MarketRoute,
} from '../packages/core/market-route.js';
import { matchedExecution, reviewRoute } from '../packages/core/market-review.js';
import { JUPITER } from '../packages/core/pool-routers.js';
import { calculate } from '../packages/core/trace.js';
import { SOL, type Event } from '../packages/core/types.js';

const [dir, baseline, feesPath, ...exclude] = process.argv.slice(2);
const previous = baseline === '-' ? undefined : baseline;
const feeFile = feesPath === '-' ? undefined : feesPath;
assert(dir, 'Expected capture directory and optional previous JSON report');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const registry = read('data/registry.json');
const schedules = feeFile ? read(feeFile).accounts : {};
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const sample = new Map<string, any>();
for (const file of readdirSync(dir).filter((f) => /^Jupiter[0-9]+\.json$/.test(f))) {
  for (const raw of read(join(dir, file))) {
    const sig = raw.transaction.signatures[0];
    assert(sig);
    if (sample.has(sig)) assert.deepEqual(raw, sample.get(sig), 'Conflicting records for ' + sig);
    sample.set(sig, raw);
  }
}
const signatures = [...sample.keys()].sort();
assert(signatures.length);
for (const file of exclude) {
  const prior = read(file);
  assert(Array.isArray(prior.rows) && prior.rows.length, 'Missing exclusion signatures');
  for (const { sig } of prior.rows) {
    assert(typeof sig === 'string' && sig.length, 'Invalid exclusion signature');
    assert(!sample.has(sig), 'Overlapping evaluation signature ' + sig);
  }
}
const signaturesSha256 = hash(signatures.join('\n'));
const captureSha256 = hash(signatures.map((sig) => JSON.stringify(sample.get(sig))).join('\n'));

// Enumerate actual top-level and CPI calls independently of the decoder. Unknown
// discriminators block strict credit. Exclude only event, ledger and ATA housekeeping.
const auxiliary = new Set([
  'e445a52e51cb9a1d',
  'e455b9704e4f4d02',
  '5368c096b4479cc6',
  hash('global:create_token_account').slice(0, 16),
]);
const plans = new Map<string, number>();
for (const prefix of ['', 'shared_accounts_'])
  for (const name of [
    'route',
    'route_with_token_ledger',
    'exact_out_route',
    'route_v2',
    'exact_out_route_v2',
    'route_with_attestation',
  ]) {
    const modern = name.endsWith('_v2') || name.endsWith('_attestation');
    plans.set(
      hash('global:' + prefix + name).slice(0, 16),
      8 + Number(!!prefix) + (modern ? 22 : 0),
    );
  }
function instructions(raw: any) {
  const calls: { path: string; tag: string; steps?: number }[] = [];
  function visit(ix: any, path: string) {
    assert(ix.programId, 'Expected jsonParsed instructions');
    if (ix.programId !== JUPITER) return;
    const bytes = Buffer.from(bs58.decode(ix.data));
    const tag = bytes.toString('hex', 0, 8);
    if (auxiliary.has(tag)) return;
    const offset = plans.get(tag);
    calls.push({
      path,
      tag,
      steps: offset && bytes.length >= offset + 4 ? bytes.readUInt32LE(offset) : undefined,
    });
  }
  raw.transaction.message.instructions.forEach((ix: any, i: number) => visit(ix, String(i)));
  for (const group of raw.meta.innerInstructions ?? [])
    group.instructions.forEach((ix: any, i: number) => visit(ix, group.index + '.' + i));
  return calls;
}

// Structural reachability only. Walk positive transfers from source debits to
// first pools in execution order, then follow decoded links across conversions.
// This checks continuity, not attribution or completeness of individual amounts.
function disconnected(route: MarketRoute, events: Event[]) {
  const seeds = new Set(route.inputs.map((e) => e.id));
  const pools = new Map(route.legs.map((l) => [l.input.id, l.action.id]));
  const reached = new Set<string>(),
    funded = new Set<string>();
  for (const e of [...events].sort((a, b) => a.ordinal - b.ordinal)) {
    const src = e.source + '/' + (e.kind === 'wrap' ? SOL.mint : e.asset.mint);
    if (BigInt(e.amount) <= 0n || (!seeds.has(e.id) && !funded.has(src))) continue;
    const pool = pools.get(e.id);
    if (pool) reached.add(pool);
    else if (['transfer', 'wrap', 'unwrap'].includes(e.kind))
      funded.add(e.target + '/' + (e.kind === 'unwrap' ? SOL.mint : e.asset.mint));
  }
  for (const id of reached) {
    const leg = route.legs.find((l) => l.action.id === id);
    for (const hop of leg?.onward ?? [])
      if (hop.nextActionId && BigInt(hop.maxAmount) > 0n) reached.add(hop.nextActionId);
  }
  return route.legs.filter((l) => !reached.has(l.action.id)).map((l) => l.action.path);
}

const count = () => ({}) as Record<string, number>;
const add = (table: Record<string, number>, k: string) => (table[k] = (table[k] ?? 0) + 1);
const stats = {
  sample: sample.size,
  successful: 0,
  any: 0,
  jupiter: 0,
  allReturned: 0,
  legs: 0,
  inferred: 0,
  exactPlans: 0,
  eventChecks: count(),
  byVenue: count(),
  withRouteInstruction: 0,
  routeInstructions: 0,
  multipleRoutes: 0,
  strict: 0,
  accounted: 0,
  zeroExecutions: 0,
  strictWithoutInferred: 0,
  strictWithUnexplainedBalance: 0,
  blockers: count(),
  missingPrograms: count(),
};
const rows = signatures.map((sig) => {
  const raw = sample.get(sig),
    calls = instructions(raw);
  const tx = normalize(raw, registry.programs, registry.tips);
  applyTransferFees(tx, schedules);
  assert.equal(tx.signature, sig);
  const routes = marketRoutes(tx),
    j = routes.filter((r) => r.router?.program === JUPITER);
  // Keep the original predicate even if a second invocation was omitted.
  const ok =
    !tx.failed &&
    j.length > 0 &&
    j.every((r) => !r.warnings.length && r.inputs.length && r.legs.every((l) => l.receipts.length));
  if (!tx.failed) stats.successful++;
  if (routes.length) stats.any++;
  if (j.length) stats.jupiter++;
  if (ok) stats.allReturned++;
  for (const r of routes)
    for (const l of r.legs) {
      stats.legs++;
      if (l.action.poolSwap.inferred) stats.inferred++;
      add(stats.byVenue, l.action.protocol);
    }
  const actual = calls.filter((c) => c.steps);
  stats.routeInstructions += actual.length;
  if (actual.length) stats.withRouteInstruction++;
  if (actual.length > 1) stats.multipleRoutes++;
  const issues = new Set<string>(),
    missing: Record<string, string> = {},
    unreachable: string[] = [];
  const warnings = j.flatMap((r) => r.warnings);
  if (tx.failed) issues.add('failed transaction');
  if (!calls.length) issues.add('no Jupiter route invocation');
  if (actual.length !== calls.length) issues.add('unclassified Jupiter instruction');
  if (warnings.length) issues.add('route warning');
  if (j.length !== actual.length) issues.add('route count mismatch');
  let allStepsAccounted = true;
  for (const { path, steps } of actual) {
    const route = j.find((r) => r.router?.path === path);
    const action = tx.actions.find((a) => a.path === path && a.program === JUPITER);
    const decoded = new Set(route?.legs.map((l) => l.action.path));
    for (const [p, program] of Object.entries(
      (action?.args.marketCalls ?? {}) as Record<string, string>,
    ))
      if (!decoded.has(p)) missing[p] = program;
    if (!route) {
      issues.add('route omitted');
      continue;
    }
    const zero = action?.zeroExecutions ?? [];
    const fills = positiveStepPaths(route.legs);
    const paths = new Set([...fills, ...zero.map((z) => z.path)]);
    if (paths.size !== steps || paths.size !== fills.size + zero.length) allStepsAccounted = false;
    if (fills.size !== steps) issues.add('planned step count mismatch');
    if (!route.inputs.length) issues.add('missing source debit');
    if (route.legs.some((l) => !l.receipts.length)) issues.add('missing reachable receipt');
    unreachable.push(...disconnected(route, tx.events));
  }
  if (unreachable.length) issues.add('unreachable from source');
  if (Object.keys(missing).length) issues.add('unverified venue');
  for (const program of new Set(Object.values(missing))) add(stats.missingPrograms, program);
  for (const issue of issues) add(stats.blockers, issue);
  const strict = ok && !issues.size;
  // Preserve the original positive-fill benchmark. Separately count plans
  // whose only missing fills are proven zero executions.
  const zero = j.flatMap((r) => r.router?.zeroExecutions ?? []);
  const accounted =
    ok && allStepsAccounted && [...issues].every((x) => x === 'planned step count mismatch');
  if (accounted) stats.accounted++;
  stats.zeroExecutions += zero.length;
  stats.exactPlans += actual.filter((c) =>
    tx.actions.some((a) => a.program === JUPITER && a.path === c.path && a.args.jupiterSchema),
  ).length;
  for (const r of j) for (const leg of r.legs) add(stats.eventChecks, jupiterComparison(tx, leg));
  const venues = j.flatMap((r) =>
    r.legs.map((leg) => {
      const { action, receipts } = leg;
      return {
        name: action.protocol,
        instruction: action.instruction,
        source: action.source,
        comparison: jupiterComparison(tx, leg),
        aggregateEvent: action.poolSwap.aggregateEvent,
        routerEvent: action.poolSwap.jupiterEvent,
        executionOnly: action.poolSwap.executionOnly,
        lotFill: action.poolSwap.lotFill,
        bookBudget: action.poolSwap.bookBudget,
        cashback: action.poolSwap.cashback,
        inputMint: leg.input.asset.mint,
        outputMint: leg.output.asset.mint,
        input: leg.input.amount,
        output: leg.output.amount,
        path: action.path,
        program: action.program,
        pool: action.poolSwap.pool,
        settlement: action.poolSwap.settlement,
        inferred: !!action.poolSwap.inferred,
        receipts: receipts.length,
      };
    }),
  );
  if (strict) stats.strict++;
  if (strict && venues.every((v) => !v.inferred)) stats.strictWithoutInferred++;
  const unexplained = tx.warnings.filter((w) => w.startsWith('Unexplained '));
  if (strict && unexplained.length) stats.strictWithUnexplainedBalance++;
  const nativeWarnings = tx.warnings.filter((w) =>
    /^(Unverified WSOL replay|WSOL (reserve on|close backing))/.test(w),
  );
  const reviews = j.map((r) => reviewRoute(tx, r));
  const ledger = auditLedger(raw, tx.events);
  // Exercise the actual attribution engine independently of route coverage.
  // One deterministic seed per invocation. Bounds are necessary invariants,
  // never evidence of ownership or of the uniquely correct attribution.
  const limits = new Map(tx.events.map((e) => [e.id, BigInt(e.amount)]));
  const attribution = j.flatMap((route) => {
    const seed = route.inputs.find((e) => e.kind === 'transfer' && BigInt(e.amount) > 0n);
    if (!seed) return [];
    return (['LIFO', 'FIFO', 'HAIRCUT'] as const).map((model) => {
      const result = calculate({
        transactions: [tx],
        rootEventId: seed.id,
        rootAmount: seed.amount,
        model,
        coverage: [],
        days: 7,
      });
      for (const a of Object.values(result.allocations)) {
        const n = BigInt(a.amount);
        assert(n >= 0n && n <= limits.get(a.eventId)!, 'Invalid allocation ' + a.eventId);
      }
      for (const b of result.balances)
        assert(
          BigInt(b.tracked) >= 0n && BigInt(b.tracked) <= BigInt(b.total),
          'Invalid tracked balance ' + sig,
        );
      return {
        model,
        seed: seed.path,
        receipts: route.receipts.map((e) => {
          const allocation = result.allocations[e.id];
          return {
            path: e.path,
            amount: allocation?.unavailable ? null : allocation?.amount,
            status: allocation?.status ?? 'before seed',
            reason: allocation?.reason,
          };
        }),
      };
    });
  });
  const amountsChecked =
    venues.length > 0 &&
    j.every((r) => r.legs.every((l) => matchedExecution(jupiterComparison(tx, l))));
  const missingLayouts = Object.entries(missing).map(([path, program]) => {
    const [index, inner] = path.split('.').map(Number);
    const ix =
      inner === undefined
        ? raw.transaction.message.instructions[index]
        : raw.meta.innerInstructions?.find((g: any) => g.index === index)?.instructions[inner];
    const data = ix?.data ? Buffer.from(bs58.decode(ix.data)) : undefined;
    return {
      path,
      program,
      tag: data?.toString('hex', 0, 8),
      bytes: data?.length,
      accounts: ix?.accounts?.length,
    };
  });
  return {
    sig,
    ok,
    strict,
    accounted,
    amountsChecked,
    nativeWarnings,
    limitations: tx.warnings.filter((w) => w.startsWith('Manifest self-match at ')),
    reviews,
    attribution,
    ledger,
    missingLayouts,
    reconciled:
      accounted &&
      amountsChecked &&
      reviews.every((r) => r.matched) &&
      !ledger.differences.length &&
      !unexplained.length &&
      nativeWarnings.every((w) => w.startsWith('WSOL reserve on')),
    zero,
    calls,
    venues,
    issues: [...issues],
    missing,
    unreachable,
    warnings,
    unexplained,
    nonce: tx.nonce,
    inferredRefunds: tx.warnings.filter((w) =>
      /^Inferred (rent|(?:temporary )?account) refund/.test(w),
    ),
    adjustments: tx.events
      .filter((e) => e.target.startsWith('withheld:') || e.id.includes(':native-'))
      .map((e) => ({
        path: e.path,
        kind: e.kind,
        amount: e.amount,
        mint: e.asset.mint,
        source: e.source,
        target: e.target,
        evidence: e.evidence,
        warning: e.warning,
      })),
  };
});

function compare(file: string) {
  const report = read(file);
  if (report.captureSha256) assert.equal(report.captureSha256, captureSha256, 'Capture changed');
  if (report.feeSchedulesSha256)
    assert.equal(report.feeSchedulesSha256, feeHash, 'Fee schedules changed');
  const prior = (report.rows ?? report) as typeof rows;
  assert.deepEqual(prior.map((r) => r.sig).sort(), signatures, 'Signature sample changed');
  const old = new Map(prior.map((r) => [r.sig, r]));
  const changes = (key: 'ok' | 'strict' | 'accounted' | 'reconciled') => ({
    gained: rows.filter((r) => r[key] && !old.get(r.sig)![key]).map((r) => r.sig),
    lost: rows.filter((r) => !r[key] && old.get(r.sig)![key]).map((r) => r.sig),
  });
  assert(prior.every((r) => typeof r.ok === 'boolean'));
  return {
    ...changes('ok'),
    accountedChanges: prior.every((r) => typeof r.accounted === 'boolean')
      ? changes('accounted')
      : undefined,
    reconciledChanges: prior.every((r) => typeof r.reconciled === 'boolean')
      ? changes('reconciled')
      : undefined,
    newResiduals: rows
      .filter(
        (r) =>
          r.ledger.differences.length &&
          (old.get(r.sig)?.ledger?.differences ?? old.get(r.sig)?.unexplained)?.length === 0,
      )
      .map((r) => r.sig),
    newlyDocumented: rows
      .filter(
        (r) =>
          r.strict &&
          !r.venues.some((v) => v.inferred) &&
          old.get(r.sig)?.venues?.some((v) => v.inferred),
      )
      .map((r) => r.sig),
    lostDocumented: rows
      .filter((r) => {
        const o = old.get(r.sig);
        return (
          o?.strict &&
          o.venues &&
          !o.venues.some((v) => v.inferred) &&
          (!r.strict || r.venues.some((v) => v.inferred))
        );
      })
      .map((r) => r.sig),
    strictChanges: prior.every((r) => typeof r.strict === 'boolean')
      ? changes('strict')
      : undefined,
  };
}
const feeHash = feeFile ? hash(JSON.stringify(read(feeFile))) : undefined;
const comparison = previous ? compare(previous) : undefined;
// Group by failure mechanism and instruction shape. Keep the actual
// signatures for reproduction, including failures outside the denominator.
const groups = new Map<string, Set<string>>();
for (const r of rows) {
  const reasons = new Set<string>();
  if (r.ledger.differences.length) reasons.add('RPC balance mismatch');
  if (r.calls.length && !r.reconciled) {
    for (const warning of r.limitations) reasons.add(warning.split(' at ')[0]);
    for (const m of r.missingLayouts)
      reasons.add(['Unverified invocation', m.program, m.tag, m.bytes, m.accounts].join(' / '));
    for (const issue of r.issues) reasons.add(issue);
    for (const v of r.venues)
      if (v.comparison === 'absent' || v.comparison.startsWith('different-'))
        reasons.add(v.name + ' / ' + v.comparison);
    if (!reasons.size) reasons.add(r.reviews.find((x) => !x.matched)?.title ?? 'Review required');
  }
  for (const reason of reasons) {
    if (!groups.has(reason)) groups.set(reason, new Set());
    groups.get(reason)!.add(r.sig);
  }
}
const regressions = new Set([
  ...(comparison?.lost ?? []),
  ...(comparison?.strictChanges?.lost ?? []),
  ...(comparison?.accountedChanges?.lost ?? []),
  ...(comparison?.reconciledChanges?.lost ?? []),
  ...(comparison?.newResiduals ?? []),
  ...(comparison?.lostDocumented ?? []),
]);
if (regressions.size || rows.some((r) => r.ledger.differences.length)) process.exitCode = 1;
console.log(
  JSON.stringify(
    {
      ...stats,
      reconciled: rows.filter((r) => r.reconciled).length,
      jupiterStages: rows.reduce((n, r) => n + r.venues.length, 0),
      unexplainedTransactions: rows.filter((r) => r.unexplained.length).length,
      inferredRefundTransactions: rows.filter((r) => r.inferredRefunds.length).length,
      feeSchedulesSha256: feeHash,
      checkedPairs: rows.reduce((n, r) => n + r.ledger.pairs + r.ledger.temporaryPairs, 0),
      modelRuns: rows.reduce((n, r) => n + r.attribution.length, 0),
      regressions: [...regressions],
      failureGroups: [...groups]
        .map(([reason, ids]) => ({ reason, count: ids.size, signatures: [...ids] }))
        .sort((a, b) => b.count - a.count),
      signaturesSha256,
      captureSha256,
      ...comparison,
      rows,
    },
    null,
    2,
  ),
);

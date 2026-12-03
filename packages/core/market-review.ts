import {
  jupiterComparison,
  positiveStepPaths,
  unreachableSteps,
  type MarketRoute,
} from './market-route.js';
import { JUPITER } from './pool-routers.js';
import { balanceWarnings } from './balance-check.js';
import { needsPoolSwaps } from './pool-swaps.js';
import type { NormalizedTransaction } from './types.js';

// The map, inspector, report and offline audit must use the same evidence
// thresholds. Keep route connectivity, execution amounts and transaction
// balances independent. A balanced journal cannot prove a pool identity.
export function matchedExecution(result: ReturnType<typeof jupiterComparison>) {
  return [
    'exact',
    'native',
    'fees',
    'event-only',
    'aggregate',
    'input-limit',
    'quote-budget',
    'lot-budget',
    'book-budget',
  ].includes(result);
}

export function reviewRoute(tx: NormalizedTransaction, route: MarketRoute) {
  const jupiter = route.router?.program === JUPITER;
  const paths = positiveStepPaths(route.legs);
  const zero = route.router?.zeroExecutions?.length ?? 0;
  const missing = jupiter ? unreachableSteps(tx, route) : [];
  const gaps = [...route.warnings];
  if (jupiter) {
    if (!route.inputs.length) gaps.push('The actual source debit could not be established.');
    if (missing.length)
      gaps.push('No funded path from the source to instruction ' + missing.join(', ') + '.');
    if (paths.size + zero !== Number(route.router?.args.marketPlanSteps) && !gaps.length)
      gaps.push('The number of verified steps differs from the route plan.');
  }
  const withoutReceipt = route.legs.filter((l) => !l.receipts.length);
  if (withoutReceipt.length)
    gaps.push(
      'No linked receipt for instruction ' +
        withoutReceipt.map((l) => l.action.path).join(', ') +
        '.',
    );
  const unmatched = jupiter
    ? route.legs
        .filter((l) => !matchedExecution(jupiterComparison(tx, l)))
        .map((l) => l.action.path)
    : [];
  const balances = [
    ...new Set([
      ...balanceWarnings(tx),
      ...tx.warnings.filter((w) =>
        /^(Unexplained |Unverified WSOL replay|WSOL close backing|Token-2022 fee schedules)/.test(
          w,
        ),
      ),
    ]),
  ];
  if (!tx.balances.length) balances.push('Account balance snapshots are missing.');
  if (needsPoolSwaps(tx))
    balances.push('This saved transaction still needs a check against its original evidence.');
  const inferred = route.legs.filter((l) => l.action.poolSwap.inferred).map((l) => l.action.path);
  const estimates = tx.warnings.filter((w) => /^(Inferred |WSOL reserve on )/.test(w));
  const eventOnly = route.legs.some((l) => l.action.poolSwap.executionOnly);
  const pathComplete = !gaps.length;
  const matched = jupiter && pathComplete && !unmatched.length && !balances.length;
  const qualified = !!(inferred.length || estimates.length || eventOnly);
  const title = !pathComplete
    ? 'Incomplete path'
    : balances.length
      ? 'Balance unresolved'
      : unmatched.length
        ? 'Amounts unverified'
        : matched
          ? 'Path and amounts matched'
          : 'Observed transfers';
  const details = [
    ...gaps,
    ...(unmatched.length
      ? ['Jupiter amounts could not be verified at ' + unmatched.join(', ') + '.']
      : []),
    ...balances,
    ...(inferred.length ? ['Venue layout inferred at ' + inferred.join(', ') + '.'] : []),
    ...(eventOnly ? ['Execution events match, but part of the plan is undecoded.'] : []),
    ...estimates,
  ];
  return {
    title,
    details,
    matched,
    pathComplete,
    qualified,
    missing,
    unmatched,
    balances,
    steps: paths.size,
    zero,
  };
}

import { calculate } from './trace.js';
import { modelAllocations } from './incidents.js';
import type { Allocation, Event, Model, Snapshot } from './types.js';

export type PathEstimate = { model: Model; allocation: Allocation | undefined };

// Earlier maps saved a single input/output pair from a decoded swap. Recover the
// whole conversion from its original transaction without rewriting the saved case.
export function resolveConnectionPath(s: Snapshot, ids: readonly string[]): Event[] | undefined {
  if (!ids.length || new Set(ids).size !== ids.length) return;
  const selected = new Set(ids);
  const byId = new Map<string, Event>();
  const operations = new Map<string, Event[]>();
  for (const tx of s.transactions) {
    if (!tx.events.some((e) => selected.has(e.id))) continue;
    for (const event of tx.events) byId.set(event.id, event);
    for (const action of tx.actions) {
      const swap = action.swap;
      if (
        !swap ||
        !swap.input.some((id) => selected.has(id)) ||
        !swap.output.some((id) => selected.has(id))
      )
        continue;
      const legs = new Set([...swap.input, ...swap.output]);
      // A first or last transfer at a pool is itself a possible search endpoint.
      if (legs.has(ids[0]) || legs.has(ids[ids.length - 1])) continue;
      const events = tx.events.filter((e) => legs.has(e.id));
      if (events.length !== legs.size) return;
      for (const event of events) operations.set(event.id, events);
    }
  }
  const added = new Set<string>(),
    path: Event[] = [];
  for (const id of ids) {
    const event = byId.get(id);
    if (!event) return;
    for (const leg of operations.get(id) ?? [event]) {
      if (added.has(leg.id)) continue;
      path.push(leg);
      added.add(leg.id);
    }
  }
  return path;
}

// Keep only the three allocations for a requested payment, never 100 full ledgers.
const estimates = new WeakMap<
  Snapshot['transactions'],
  {
    coverage: Snapshot['coverage'];
    days: number;
    values: Map<string, PathEstimate[]>;
  }
>();

// With all other credits excluded, tracked units can only inhabit an account
// named by the path. Replay every debit, refill and balance check for those
// accounts. Keep the whole slot so an unknown transaction order remains visible.
export function ledgerForPath(s: Snapshot, path: readonly Event[]) {
  const ids = new Set(path.map((e) => e.id));
  const signatures = new Set(path.map((e) => e.signature));
  const debits = new Set<string>(),
    credits = new Set<string>();
  for (const tx of s.transactions) {
    if (!signatures.has(tx.signature)) continue;
    for (const { swap } of tx.actions) {
      if (!swap || ![...swap.input, ...swap.output].every((id) => ids.has(id))) continue;
      swap.input.forEach((id) => debits.add(id));
      swap.output.forEach((id) => credits.add(id));
    }
  }
  // A decoded conversion credits the trader's output from the pooled inputs.
  // The vault never receives the trader's tracked lots. Its other users' activity
  // cannot change that share. A vault used by another ordinary leg stays included.
  const accounts = new Set<string>();
  for (const e of path) {
    if (!credits.has(e.id)) accounts.add(e.source);
    if (!debits.has(e.id)) accounts.add(e.target);
  }
  const slots = new Set<number>();
  for (const tx of s.transactions) {
    if (
      signatures.has(tx.signature) ||
      tx.balances.some((b) => accounts.has(b.account)) ||
      tx.events.some((e) => accounts.has(e.source) || accounts.has(e.target))
    )
      slots.add(tx.slot);
  }
  return s.transactions.filter((tx) => slots.has(tx.slot));
}

export function calculateEstimates(
  s: Pick<Snapshot, 'transactions' | 'coverage' | 'days'>,
  rootEventId: string,
  rootAmount: string,
  paymentId: string,
  permitted?: ReadonlySet<string>,
) {
  return (['LIFO', 'FIFO', 'HAIRCUT'] as const).map((model) => ({
    model,
    allocation: calculate({ ...s, model, rootEventId, rootAmount }, paymentId, permitted)
      .allocations[paymentId],
  }));
}

function cacheFor(s: Snapshot) {
  let cache = estimates.get(s.transactions);
  if (!cache || cache.coverage !== s.coverage || cache.days !== s.days) {
    cache = { coverage: s.coverage, days: s.days, values: new Map() };
    estimates.set(s.transactions, cache);
  }
  return cache.values;
}

function storeEstimate(cache: Map<string, PathEstimate[]>, key: string, rows: PathEstimate[]) {
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(key, rows);
  return rows;
}

function keyFor(source: Event, payment: Event, ids: readonly string[]) {
  return JSON.stringify([source.id, source.amount, payment.id, ids]);
}
export function cachedPathEstimate(s: Snapshot, path: readonly Event[]) {
  return cacheFor(s).get(
    keyFor(
      path[0],
      path.at(-1)!,
      path.map((e) => e.id),
    ),
  );
}
export function storePathEstimate(s: Snapshot, path: readonly Event[], rows: PathEstimate[]) {
  return storeEstimate(
    cacheFor(s),
    keyFor(
      path[0],
      path.at(-1)!,
      path.map((e) => e.id),
    ),
    rows,
  );
}

function evaluate(
  s: Snapshot,
  path: readonly Event[],
  payment: Event | undefined,
  restrict: boolean,
) {
  if (!path.length || !payment) return [];
  const source = path[0];
  const cache = cacheFor(s);
  const ids = restrict ? path.map((e) => e.id) : [];
  const key = keyFor(source, payment, ids);
  const existing = cache.get(key);
  if (existing) return existing;
  const permitted = restrict ? new Set(ids) : undefined;
  const ledger = restrict ? ledgerForPath(s, path) : s.transactions;
  const caseValues =
    !restrict && s.rootEventId === source.id && s.rootAmount === source.amount
      ? modelAllocations(s, payment)
      : undefined;
  const result =
    caseValues ??
    calculateEstimates(
      { ...s, transactions: ledger },
      source.id,
      source.amount,
      payment.id,
      permitted,
    );
  return storeEstimate(cache, key, result);
}

export function pathAttribution(s: Snapshot, path: readonly Event[], payment = path.at(-1)) {
  return evaluate(s, path, payment, true);
}

export function sourceAttribution(s: Snapshot, path: readonly Event[], payment = path.at(-1)) {
  return evaluate(s, path, payment, false);
}

export function contributionStatus(rows: readonly PathEstimate[]) {
  if (
    !rows.length ||
    rows.some(({ allocation }) => !allocation || allocation.status === 'uncertain')
  )
    return 'Attribution uncertain';
  return rows.some(({ allocation }) => BigInt(allocation!.amount) > 0n)
    ? 'Modeled contribution'
    : 'No contribution in any model';
}

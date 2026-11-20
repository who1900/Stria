import { serviceBoundary } from './entities.js';
import type { Snapshot } from './types.js';
import { calculate } from './trace.js';

// Re-evaluate known wallets after each completed history: a return transfer can
// make a later outflow attributable without fetching the same wallet again.
export function discoverFrontier(
  snapshot: Snapshot,
  depths: Map<string, number>,
  visited: Set<string>,
  maxDepth: number,
) {
  const result = calculate(snapshot);
  const actions = new Map(snapshot.transactions.flatMap((t) => t.actions).map((a) => [a.id, a]));
  const stops = new Set<string>();
  const internalAccounts = new Set(
    snapshot.transactions.flatMap((t) => [
      ...t.events.filter((e) => e.kind === 'rent' || e.kind === 'wrap').map((e) => e.target),
      ...t.balances.filter((b) => b.owner).map((b) => b.account),
    ]),
  );
  const events = snapshot.transactions
    .flatMap((t) => t.events)
    .filter(
      (e) =>
        ['transfer', 'unwrap'].includes(e.kind) &&
        BigInt(result.allocations[e.id]?.amount ?? '0') > 0n,
    );
  let changed: boolean;
  do {
    changed = false;
    for (const e of events) {
      const source = e.sourceOwner ?? e.source;
      const depth = depths.get(source);
      if (depth === undefined || depth >= maxDepth || !visited.has(source)) continue;
      const action = e.actionId ? actions.get(e.actionId) : undefined;
      if (action?.bridge || action?.swap?.input.includes(e.id)) continue;
      if (result.allocations[e.id].status === 'uncertain') {
        stops.add('Some branches stopped at uncertain attribution');
        continue;
      }
      if (action?.kind === 'swap' && !action.swap) {
        stops.add('Some branches stopped at an ambiguous swap boundary');
        continue;
      }
      const target = e.targetOwner ?? e.target;
      if (!e.targetOwner && e.kind === 'transfer' && internalAccounts.has(target)) continue;
      if (target.includes(':') || serviceBoundary(snapshot, target)) continue;
      if ((depths.get(target) ?? Infinity) > depth + 1) {
        depths.set(target, depth + 1);
        changed = true;
      }
    }
  } while (changed);
  return {
    frontier: [...depths]
      .filter(([address]) => !visited.has(address))
      .map(([address, depth]) => ({ address, depth }))
      .sort((a, b) => a.depth - b.depth),
    stops,
  };
}

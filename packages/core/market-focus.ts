import { marketRoutes } from './market-route.js';
import { JUPITER } from './pool-routers.js';
import { reviewRoute } from './market-review.js';
import { WSOL, type Event, type NormalizedTransaction } from './types.js';

export function historyAddress(output: Event) {
  return output.asset.mint === WSOL ? (output.targetOwner ?? output.target) : output.target;
}

// Keep both branches of a split and their actual settlement on the canvas.
// Fees stay in the inspector. Clear focus restores every recorded movement.
export function marketFocus(tx: NormalizedTransaction) {
  const routes = marketRoutes(tx);
  if (!routes.length || routes.some((r) => !r.receipts.length || !reviewRoute(tx, r).pathComplete))
    return;
  const visible = new Set(routes.map((r) => r.router?.id));
  if (
    tx.actions.some(
      (a) => a.program === JUPITER && a.args.marketPlanSteps !== undefined && !visible.has(a.id),
    )
  )
    return;
  const legs = routes.flatMap((r) => r.legs);
  const fees = new Set(legs.flatMap((l) => l.action.poolSwap.fees ?? []));
  const ids = new Set<string>();
  for (const r of routes) {
    for (const e of [...r.inputs, ...r.receipts])
      if (!fees.has(e.id) && !e.target.startsWith('withheld:')) ids.add(e.id);
    for (const leg of r.legs) {
      ids.add(leg.input.id);
      ids.add(leg.output.id);
      for (const hop of leg.onward) if (!fees.has(hop.event.id)) ids.add(hop.event.id);
    }
  }
  return {
    ids: [...ids],
    multiple: legs.length > 1,
    settlement: legs.some((l) => l.action.poolSwap.settlement),
  };
}

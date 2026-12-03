import { marketRoutes } from '../../../packages/core/market-route';
import { needsPoolSwaps } from '../../../packages/core/pool-swaps';
import {
  short,
  type Action,
  type Event,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';

export function venueName(action: Action) {
  switch (action.protocol) {
    case 'Pump AMM':
      return 'PumpSwap';
    case 'Meteora':
      return 'Meteora DLMM';
    case 'Orca':
      return 'Orca Whirlpool';
    default:
      return action.protocol;
  }
}

// Give each actual pool invocation its own node on a transaction map. A Jupiter
// authority can hold several assets at once. Keep its relay token accounts apart.
export function poolMap(tx: NormalizedTransaction, visible: ReadonlySet<string>) {
  const routes = marketRoutes(tx);
  const legs = routes.flatMap((r) => r.legs);
  if (!legs.length || legs.some((l) => !visible.has(l.input.id) || !visible.has(l.output.id)))
    return;
  const source = new Map<string, Action>(),
    target = new Map<string, Action>();
  const labels = new Map<string, string>();
  const relays = new Set<string>();
  const terminals = new Set(routes.flatMap((r) => r.receipts.map((e) => e.id)));
  for (const [i, leg] of legs.entries()) {
    source.set(leg.output.id, leg.action);
    target.set(leg.input.id, leg.action);
    labels.set(
      leg.action.id,
      (legs.length > 1 ? i + 1 + ' · ' : '') +
        (leg.action.poolSwap.settlement
          ? {
              rfq: 'Maker',
              'stake-deposit': 'Stake',
              'stake-withdraw': 'Unstake',
              'lend-redeem': 'Redeem',
              'hylo-exchange': 'Exchange',
            }[leg.action.poolSwap.settlement.kind] +
            ' · ' +
            short(leg.action.poolSwap.settlement.address)
          : short(leg.action.poolSwap.pool)),
    );
    if (!terminals.has(leg.output.id)) relays.add(leg.output.target);
    for (const hop of leg.onward) {
      if (!terminals.has(hop.event.id) && hop.event.kind === 'transfer' && !hop.nextActionId)
        relays.add(hop.event.target);
    }
  }
  // Split inputs can share a funded router account even if no pool paid it.
  const funded = new Set(
    tx.events.filter((e) => e.kind === 'transfer' && !terminals.has(e.id)).map((e) => e.target),
  );
  for (const leg of legs) if (funded.has(leg.input.source)) relays.add(leg.input.source);
  const side = (e: Event, end: 'source' | 'target', owner: string) =>
    (end === 'source' ? source : target).get(e.id)?.id ?? (relays.has(e[end]) ? e[end] : owner);
  return { legs, labels, side };
}

type StageBookmark = { caseId: string; signature: string; output: string };

export function savedExecution(s: Snapshot, bookmark?: StageBookmark) {
  if (bookmark?.caseId === s.id && !s.view.hiddenTransactions?.includes(bookmark.signature)) {
    const tx = s.transactions.find((t) => t.signature === bookmark.signature);
    const output = bookmark.output;
    if (tx?.events.some((e) => e.id === output)) {
      const action = tx.actions.find((a) => a.poolSwap?.output === output);
      if (action) return { id: action.id, output };
      // Older journals resolve their pool instructions lazily from the transfer.
      if (needsPoolSwaps(tx)) return { id: output, output };
    }
  }
  const action = defaultExecution(s);
  if (action?.poolSwap) return { id: action.id, output: action.poolSwap.output };
}

function defaultExecution(s: Snapshot) {
  if (s.rootEventId || s.view.walletAddress) return;
  const receipt = s.coverage.filter((c) => c.afterOutput).at(-1)?.afterOutput;
  if (s.transactions.length !== 1 && (!receipt || !s.view.focusEvents?.includes(receipt))) return;
  const tx =
    s.transactions.length === 1
      ? s.transactions[0]
      : s.transactions.find((t) => t.events.some((e) => e.id === receipt));
  if (!tx || s.view.hiddenTransactions?.includes(tx.signature)) return;
  const routes = marketRoutes(tx);
  if (!receipt) return routes[0]?.legs[0]?.action;
  const route = routes.find((r) => r.receipts.some((e) => e.id === receipt));
  return (
    route?.legs.find((l) => l.output.id === receipt)?.action ??
    route?.legs.find((l) => l.receipts.some((e) => e.id === receipt))?.action ??
    route?.legs[0]?.action
  );
}

import { assetTotals } from '../../../packages/core/flow-analysis';
import type { MapSignal } from '../../../packages/core/map-signals';
import { usdValue } from '../../../packages/core/valuation';
import {
  formatAmount,
  short,
  SOL,
  type Event,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';

export function movementAmount(e: Event) {
  return formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
}

export function movementTime(e: Event) {
  return e.time === null
    ? 'Slot ' + e.slot
    : new Date(e.time * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function isQuietRoute(s: Pick<Snapshot, 'prices'>, events: readonly Event[]) {
  let dollars = 0;
  let priced = 0;
  let unpricedLamports = 0n;
  for (const event of events) {
    const charge = event.kind === 'fee' || event.kind === 'tip' || event.kind === 'rent';
    if (!charge && event.kind !== 'transfer') return false;
    const value = usdValue(s, event);
    if (value !== null && Number.isFinite(value) && value >= 0) {
      priced++;
      dollars += value;
    } else {
      if (!charge || event.asset.id !== SOL.id) return false;
      unpricedLamports += BigInt(event.amount);
    }
  }
  if (!events.length) return false;
  if (!priced) return unpricedLamports <= 5000n;
  // A sum on the dollar boundary can round down by up to one ULP per addition.
  return priced === events.length && dollars < 1 - priced * Number.EPSILON;
}

// Equivalent decoded executions can recur under different signatures. Include every
// economic leg and the actual program/accounts; identical input amounts alone are weak evidence.
export function routeExecutionKeys(txs: NormalizedTransaction[]) {
  const result = new Map<string, string>();
  for (const tx of txs) {
    if (tx.failed || !tx.actions.some((a) => a.swap || a.bridge)) continue;
    const indexed = new Map(tx.events.map((e) => [e.id, e]));
    for (const a of tx.actions) {
      if (!a.swap && !a.bridge) continue;
      if (a.bridge && (!a.bridge.destination || !a.bridge.recipient)) continue;
      const members = a.swap ? [...a.swap.input, ...a.swap.output] : a.eventIds;
      if (!members.length || !members.every((id) => indexed.has(id))) continue;
      const input = new Set(a.swap?.input);
      const side = (id: string) => (a.swap ? (input.has(id) ? 'input' : 'output') : 'bridge');
      const fingerprint = JSON.stringify([
        a.kind,
        a.program,
        a.instruction,
        a.protocol,
        Object.entries(a.accounts).sort(),
        a.swap?.owner,
        a.bridge?.mode,
        a.bridge?.destination,
        a.bridge?.recipient,
        members.map((id) => {
          const e = indexed.get(id)!;
          return [side(id), e.source, e.target, e.asset.id, e.amount, e.kind];
        }),
      ]);
      for (const id of members) result.set(id, fingerprint + side(id));
    }
  }
  return result;
}

export function summarizeRoute(
  events: Event[],
  signals: ReadonlyMap<string, readonly MapSignal[]>,
  executionKeys: ReadonlyMap<string, string>,
) {
  const parts = new Map<string, number[]>();
  const allSignals = new Map<string, MapSignal>();
  let common: MapSignal[] = [];
  const signatureCount = new Set(events.map((e) => e.signature)).size;
  events.forEach((e, index) => {
    const evidence = signals.get(e.id) ?? [];
    for (const s of evidence) if (!allSignals.has(s.kind)) allSignals.set(s.kind, s);
    common =
      index === 0
        ? [...evidence]
        : common.filter((s) =>
            evidence.some(
              (v) =>
                v.kind === s.kind &&
                v.role === s.role &&
                v.label === s.label &&
                v.address === s.address,
            ),
          );
    // Keep distinct instruction executions separate. Matching simple transfers can recur
    // across signatures. Group membership on the canvas never changes their raw endpoints.
    const key = JSON.stringify([
      e.source,
      e.target,
      e.sourceOwner,
      e.targetOwner,
      e.kind,
      e.asset.id,
      e.asset.mint,
      e.asset.program,
      e.amount,
      e.program,
      executionKeys.get(e.id) ?? e.actionId,
      evidence.map((s) => [s.kind, s.role, s.address, s.label]),
    ]);
    const group = parts.get(key);
    if (group) group.push(index);
    else parts.set(key, [index]);
  });
  const batches = [...parts.values()];
  const totals = assetTotals(events);
  const symbols = new Map<string, number>();
  for (const { asset } of totals) symbols.set(asset.symbol, (symbols.get(asset.symbol) ?? 0) + 1);
  const amounts = totals.map(
    ({ asset, amount }) =>
      formatAmount(amount.toString(), asset.decimals, asset.decimals) +
      ' ' +
      asset.symbol +
      (symbols.get(asset.symbol)! > 1 ? ' (' + short(asset.mint) + ')' : ''),
  );
  const identical = events.length > 1 && batches.length === 1;
  const total =
    'Σ ' + amounts[0] + (amounts.length > 1 ? ' +' + (amounts.length - 1) + ' assets' : '');
  const count =
    events.length +
    (identical ? ' matching movements' : ' movements') +
    ' · ' +
    signatureCount +
    (signatureCount === 1 ? ' transaction' : ' transactions');
  return {
    batches,
    amounts,
    identical,
    count,
    total,
    common,
    kinds: [...allSignals.values()],
  };
}

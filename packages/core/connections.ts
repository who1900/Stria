import { defaultTraceDepth, maxTraceDepth, ordered, type Snapshot, type Event } from './types.js';
import { serviceBoundary } from './entities.js';
export const sender = (e: Event) => e.sourceOwner ?? e.source;
export const recipient = (e: Event) => e.targetOwner ?? e.target;
export interface Connection {
  events: Event[];
  wallets: string[];
}
export const maxConnectionIntermediaries = maxTraceDepth - 1;
export const defaultConnectionIntermediaries = defaultTraceDepth - 1;
export function findConnections(
  s: Snapshot,
  addresses: string[],
  orderedRoute: boolean,
  start: number,
  end: number,
  maxIntermediaries = defaultConnectionIntermediaries,
) {
  if (
    !Number.isInteger(maxIntermediaries) ||
    maxIntermediaries < 0 ||
    maxIntermediaries > maxConnectionIntermediaries
  ) {
    throw new RangeError('Unsupported connection search depth');
  }
  const bySource = new Map<string, Event[]>(),
    authorities = new Set<string>();
  const incoming = new Map<string, Set<string>>();
  const conversions = new Map<
    string,
    { input: Event; output: Event; events: Event[]; unwrapped: Event[] }[]
  >();

  for (const tx of ordered(s.transactions)) {
    if (tx.failed || tx.time === null || tx.time < start || tx.time > end) continue;
    const byId = new Map(tx.events.map((e) => [e.id, e]));
    for (const e of tx.events) {
      if (e.kind !== 'transfer' || e.amount === '0' || sender(e) === recipient(e)) continue;
      const wallet = sender(e);
      if (!bySource.has(wallet)) bySource.set(wallet, []);
      bySource.get(wallet)!.push(e);
      const dest = recipient(e);
      if (!incoming.has(dest)) incoming.set(dest, new Set());
      incoming.get(dest)!.add(wallet);
    }
    for (const a of tx.actions) {
      if (a.accounts.programAuthority) authorities.add(a.accounts.programAuthority);
      if (!a.swap) continue;
      const owner = a.swap.owner;
      const inputs = a.swap.input.map((id) => byId.get(id));
      const outputs = a.swap.output.map((id) => byId.get(id));
      const input = inputs[0],
        output = outputs[0];
      if (
        !input ||
        !output ||
        input.asset.id === output.asset.id ||
        !inputs.every((e) => e && sender(e) === owner && e.asset.id === input.asset.id) ||
        !outputs.every((e) => e && recipient(e) === owner && e.asset.id === output.asset.id)
      )
        continue;
      const ids = new Set([...a.swap.input, ...a.swap.output]);
      const events = tx.events.filter((e) => ids.has(e.id));
      const unwrapped =
        output.asset.mint === 'So11111111111111111111111111111111111111112'
          ? tx.events.filter(
              (e) =>
                e.kind === 'unwrap' &&
                e.target === owner &&
                outputs.some((out) => out!.target === e.source && out!.ordinal < e.ordinal),
            )
          : [];
      if (!conversions.has(owner)) conversions.set(owner, []);
      conversions.get(owner)!.push({ input, output, events, unwrapped });
    }
  }
  const later = (a: Event, b: Event) =>
    a.slot < b.slot ||
    (a.slot === b.slot &&
      (a.signature === b.signature
        ? a.ordinal < b.ordinal
        : a.transactionIndex !== null &&
          b.transactionIndex !== null &&
          a.transactionIndex < b.transactionIndex));
  function* connect(first: Event | undefined, next: Event): Generator<Event[]> {
    if (!first) {
      yield [];
      return;
    }
    if (!later(first, next)) return;
    if (first.asset.id === next.asset.id) {
      yield [];
      return;
    }
    for (const { input, output, events, unwrapped } of conversions.get(recipient(first)) ?? []) {
      if (!budget()) return;
      if (
        first.asset.id !== input.asset.id ||
        !later(first, events[0]) ||
        !later(events.at(-1)!, next)
      )
        continue;
      if (output.asset.id === next.asset.id) {
        yield events;
        continue;
      }
      if (next.asset.mint === 'SOL') {
        const principal = unwrapped.filter((e) => later(e, next));
        if (principal.length) yield [...events, ...principal].sort((a, b) => a.ordinal - b.ordinal);
      }
    }
  }
  const routes: Connection[] = [],
    routeKeys = new Set<string>(),
    peers = new Map<string, Set<string>>();
  let checks = 0,
    limited = false;
  const budget = () => {
    if (++checks > 150000 || routes.length >= 100) {
      limited = true;
      return false;
    }
    return true;
  };
  for (const a of addresses)
    for (const e of bySource.get(a) ?? []) {
      const b = recipient(e);
      if (!peers.has(b)) peers.set(b, new Set());
      peers.get(b)!.add(a);
    }
  // Reverse reachability is a lower bound. Chronology and asset continuity are
  // checked against the actual movements during forward traversal.
  const distances = new Map<string, Map<string, number>>();
  function distancesTo(target: string) {
    const cached = distances.get(target);
    if (cached) return cached;
    const result = new Map([[target, 0]]);
    let frontier = [target];
    for (let hops = 1; hops <= maxIntermediaries + 1 && frontier.length; hops++) {
      const next: string[] = [];
      for (const wallet of frontier) {
        for (const source of incoming.get(wallet) ?? []) {
          if (result.has(source)) continue;
          result.set(source, hops);
          if (
            !authorities.has(source) &&
            !serviceBoundary(s, source) &&
            !addresses.includes(source)
          )
            next.push(source);
        }
      }
      frontier = next;
    }
    distances.set(target, result);
    return result;
  }
  function visit(
    wallet: string,
    targets: string[],
    events: Event[],
    wallets: string[],
    segmentHops: number,
    totalHops: number,
  ) {
    const distance = distancesTo(targets[0]);
    const laterSegments = targets.length - 1;
    // Reserve at least one transfer for each remaining requested segment.
    const maxHere = Math.min(segmentHops, totalHops - laterSegments);
    const minHere = Math.max(1, totalHops - laterSegments * hopsPerSegment);
    if (minHere > maxHere || (distance.get(wallet) ?? Infinity) > maxHere) return;
    for (const e of bySource.get(wallet) ?? []) {
      if (!budget()) return;
      const dest = recipient(e);
      if (wallets.includes(dest) || (distance.get(dest) ?? Infinity) >= maxHere) continue;
      const arrived = dest === targets[0];
      if (arrived && minHere > 1) continue;
      if (
        !arrived &&
        (addresses.includes(dest) || authorities.has(dest) || serviceBoundary(s, dest))
      )
        continue;
      for (const conversion of connect(events.at(-1), e)) {
        if (!budget()) return;
        const nextEvents = [...events, ...conversion, e],
          nextWallets = [...wallets, dest];
        if (!arrived) visit(dest, targets, nextEvents, nextWallets, segmentHops - 1, totalHops - 1);
        else if (targets.length === 1) {
          const key = JSON.stringify(nextEvents.map((event) => event.id));
          if (!routeKeys.has(key)) {
            routeKeys.add(key);
            routes.push({ events: nextEvents, wallets: nextWallets });
          }
        } else if (!authorities.has(dest) && !serviceBoundary(s, dest))
          visit(dest, targets.slice(1), nextEvents, nextWallets, hopsPerSegment, totalHops - 1);
      }
    }
  }
  // Search each exact length across all requested pairs before exploring longer paths.
  // A single shared budget bounds repeated work without keeping every partial route in memory.
  const hopsPerSegment = maxIntermediaries + 1;
  const segments = orderedRoute ? addresses.length - 1 : 1;
  const maxTotalHops = Math.min(hopsPerSegment * segments, bySource.size);
  for (let hops = segments; hops <= maxTotalHops && !limited; hops++) {
    if (orderedRoute)
      visit(addresses[0], addresses.slice(1), [], [addresses[0]], hopsPerSegment, hops);
    else
      for (const a of addresses)
        for (const b of addresses)
          if (a !== b && !limited) visit(a, [b], [], [a], hopsPerSegment, hops);
  }
  return { routes, common: [...peers].filter(([, owners]) => owners.size > 1), limited };
}

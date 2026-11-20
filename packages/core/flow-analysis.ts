import { ordered, type Event, type Snapshot, type ViewSettings } from './types.js';
import { accountLabel } from './entities.js';

export const sender = (e: Event) => e.sourceOwner ?? e.source;
export const recipient = (e: Event) => e.targetOwner ?? e.target;
export function transfers(s: Snapshot) {
  return ordered(s.transactions)
    .filter((t) => !t.failed)
    .flatMap((t) => t.events)
    .filter((e) => e.kind === 'transfer' && sender(e) !== recipient(e) && BigInt(e.amount) > 0n);
}
export function assetTotals(events: Event[]) {
  const totals = new Map<string, { asset: Event['asset']; amount: bigint; count: number }>();
  for (const e of events) {
    const row = totals.get(e.asset.id) ?? { asset: e.asset, amount: 0n, count: 0 };
    row.amount += BigInt(e.amount);
    row.count++;
    totals.set(e.asset.id, row);
  }
  return [...totals.values()];
}
// Round the threshold up to the next representable base unit.
function minimum(text: string, decimals: number) {
  const [whole, fraction = ''] = text.split('.');
  return (
    BigInt((whole || '0') + fraction.slice(0, decimals).padEnd(decimals, '0')) +
    (/[1-9]/.test(fraction.slice(decimals)) ? 1n : 0n)
  );
}
export function screenEvents(events: Event[], v: ViewSettings) {
  const groups = new Map<string, Event[]>();
  const eligible = events.filter(
    (e) => (!v.asset || e.asset.mint === v.asset) && !(v.hideTips && e.kind === 'tip'),
  );
  const keep = new Set<string>();
  for (const e of eligible) {
    if (BigInt(e.amount) >= minimum(v.dust, e.asset.decimals)) keep.add(e.id);
    if (!v.aggregateHours || e.kind !== 'transfer' || e.time === null) continue;
    const key = JSON.stringify([sender(e), recipient(e), e.asset.id]);
    const group = groups.get(key) ?? [];
    group.push(e);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.time! - b.time!);
    const threshold = minimum(v.dust, group[0].asset.decimals);
    let start = 0,
      marked = -1,
      sum = 0n;
    for (let end = 0; end < group.length; end++) {
      sum += BigInt(group[end].amount);
      while (group[end].time! - group[start].time! > v.aggregateHours! * 3600)
        sum -= BigInt(group[start++].amount);
      if (sum >= threshold) {
        for (let i = Math.max(start, marked + 1); i <= end; i++) keep.add(group[i].id);
        marked = end;
      }
    }
  }
  return {
    visible: events.filter((e) => keep.has(e.id)),
    hidden: events.filter((e) => !keep.has(e.id)),
  };
}
export function follows(a: Event, b: Event) {
  if (a.signature === b.signature) return a.ordinal < b.ordinal;
  return (
    a.slot < b.slot ||
    (a.slot === b.slot &&
      a.transactionIndex !== null &&
      b.transactionIndex !== null &&
      a.transactionIndex < b.transactionIndex)
  );
}
export type Seed = { address: string; anchor?: Event };
type Link = { event: Event; previous?: Link };
function path(link: Link) {
  const events: Event[] = [];
  for (let node: Link | undefined = link; node; node = node.previous) events.push(node.event);
  return events.reverse();
}
// Track alternate same-slot arrivals when instruction order across transactions is unknown.
export function commonRecipients(s: Snapshot, inputs: Seed[]) {
  if (inputs.length < 2) return [];
  const moves = transfers(s);
  const tables = inputs.map((seed) => {
    const arrivals = new Map<string, Link[]>();
    if (seed.anchor) arrivals.set(seed.address, [{ event: seed.anchor }]);
    for (const e of moves) {
      const from = sender(e),
        to = recipient(e);
      if (to === seed.address) continue;
      const direct = from === seed.address && (!seed.anchor || follows(seed.anchor, e));
      const label = accountLabel(s, from);
      if (!direct && label && ['cex', 'bridge', 'program'].includes(label.category)) continue;
      const previous = direct ? undefined : arrivals.get(from)?.find((n) => follows(n.event, e));
      if (!direct && !previous) continue;
      const known = arrivals.get(to) ?? [];
      if (known.length && (known[0].event.slot < e.slot || known.some((n) => follows(n.event, e))))
        continue;
      known.push({
        event: e,
        previous: previous ?? (seed.anchor ? { event: seed.anchor } : undefined),
      });
      arrivals.set(to, known);
    }
    return arrivals;
  });
  const order = new Map(moves.map((e, i) => [e.id, i]));
  return [...tables[0].keys()]
    .filter((k) => tables.every((t) => t.has(k)))
    .map((address) => {
      const links = tables.map((t) => t.get(address)![0]);
      return {
        address,
        rank: Math.max(...links.map((n) => order.get(n.event.id)!)),
        paths: links.map(path),
      };
    })
    .sort((a, b) => a.rank - b.rank);
}

// A return needs a chronologically reachable outward leg in the same asset.
// Keep every qualifying branch; an observed path alone does not establish attribution.
export function returnRoutes(s: Snapshot, moves: Event[], address: string) {
  // Two temporal scans avoid constructing every pair of incoming/outgoing legs at a busy hub.
  function scan(events: Event[], backwards: boolean) {
    const reached = new Map<string, Event[]>();
    const eligible = new Set<string>();
    const precedes = (a: Event, b: Event) => (backwards ? follows(b, a) : follows(a, b));
    for (const e of events) {
      const from = backwards ? recipient(e) : sender(e),
        to = backwards ? sender(e) : recipient(e);
      if (from !== address) {
        const label = accountLabel(s, from);
        if (label && ['cex', 'bridge', 'program'].includes(label.category)) continue;
        if (!reached.get(JSON.stringify([from, e.asset.id]))?.some((p) => precedes(p, e))) continue;
      }
      eligible.add(e.id);
      if (to === address) continue;
      const key = JSON.stringify([to, e.asset.id]),
        known = reached.get(key) ?? [];
      if (!known.some((p) => precedes(p, e))) {
        known.push(e);
        reached.set(key, known);
      }
    }
    return eligible;
  }
  const forward = scan(moves, false);
  const reverse = scan([...moves].reverse(), true);
  const events = moves.filter((e) => forward.has(e.id) && reverse.has(e.id));
  return { returns: events.filter((e) => recipient(e) === address), events };
}

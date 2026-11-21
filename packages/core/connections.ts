import { ordered, type Snapshot, type Event } from './types.js';
import { serviceBoundary } from './entities.js';
export const sender = (e: Event) => e.sourceOwner ?? e.source;
export const recipient = (e: Event) => e.targetOwner ?? e.target;
export interface Connection {
  events: Event[];
  wallets: string[];
}
export function findConnections(
  s: Snapshot,
  addresses: string[],
  orderedRoute: boolean,
  start: number,
  end: number,
) {
  const bySource = new Map<string, Event[]>(),
    authorities = new Set<string>();
  const conversions = new Map<string, { input: Event; output: Event }[]>();

  for (const tx of ordered(s.transactions)) {
    if (tx.failed || tx.time === null || tx.time < start || tx.time > end) continue;
    const byId = new Map(tx.events.map((e) => [e.id, e]));
    for (const e of tx.events) {
      if (e.kind !== 'transfer' || e.amount === '0' || sender(e) === recipient(e)) continue;
      const wallet = sender(e);
      if (!bySource.has(wallet)) bySource.set(wallet, []);
      bySource.get(wallet)!.push(e);
    }
    for (const a of tx.actions) {
      if (a.accounts.programAuthority) authorities.add(a.accounts.programAuthority);
      if (!a.swap) continue;
      const owner = a.swap.owner;
      for (const i of a.swap.input)
        for (const o of a.swap.output) {
          const input = byId.get(i),
            output = byId.get(o);
          if (input && output && sender(input) === owner && recipient(output) === owner) {
            if (!conversions.has(owner)) conversions.set(owner, []);
            conversions.get(owner)!.push({ input, output });
          }
        }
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
  function connect(first: Event, next: Event): Event[][] {
    if (!later(first, next)) return [];
    if (first.asset.id === next.asset.id) return [[]];
    return (conversions.get(recipient(first)) ?? [])
      .filter(
        (c) =>
          later(first, c.input) &&
          later(c.output, next) &&
          first.asset.id === c.input.asset.id &&
          (c.output.asset.id === next.asset.id ||
            (c.output.asset.mint === 'So11111111111111111111111111111111111111112' &&
              next.asset.mint === 'SOL' &&
              unwrapped.has(c.output.id))),
      )
      .map((c) => {
        const unwrap = unwrapped.get(c.output.id);
        return c.output.asset.id !== next.asset.id && unwrap
          ? [c.input, c.output, unwrap]
          : [c.input, c.output];
      });
  }
  const unwrapped = new Map<string, Event>();
  for (const tx of s.transactions)
    for (const a of tx.actions)
      for (const id of a.swap?.output ?? []) {
        const out = tx.events.find((e) => e.id === id);
        const unwrap =
          out &&
          tx.events.find(
            (e) =>
              e.kind === 'unwrap' &&
              e.source === out.target &&
              e.target === recipient(out) &&
              e.ordinal > out.ordinal,
          );
        if (unwrap) unwrapped.set(id, unwrap);
      }
  const routes: Connection[] = [],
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
  function visit(
    wallet: string,
    targets: string[],
    events: Event[],
    wallets: string[],
    via: boolean,
  ) {
    for (const e of bySource.get(wallet) ?? []) {
      if (!budget()) return;
      const dest = recipient(e);
      if (wallets.includes(dest)) continue;
      const last = events.at(-1),
        alternatives = last ? connect(last, e) : [[]];
      for (const conversion of alternatives) {
        if (!budget()) return;
        const nextEvents = [...events, ...conversion, e],
          nextWallets = [...wallets, dest];
        if (dest === targets[0]) {
          if (targets.length === 1) routes.push({ events: nextEvents, wallets: nextWallets });
          else if (!authorities.has(dest) && !serviceBoundary(s, dest))
            visit(dest, targets.slice(1), nextEvents, nextWallets, true);
        } else if (
          via &&
          !addresses.includes(dest) &&
          bySource.has(dest) &&
          !authorities.has(dest) &&
          !serviceBoundary(s, dest)
        ) {
          visit(dest, targets, nextEvents, nextWallets, false);
        }
      }
    }
  }
  if (orderedRoute) visit(addresses[0], addresses.slice(1), [], [addresses[0]], true);
  else
    for (const a of addresses) for (const b of addresses) if (a !== b) visit(a, [b], [], [a], true);
  return { routes, common: [...peers].filter(([, owners]) => owners.size > 1), limited };
}

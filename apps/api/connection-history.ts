import { serviceBoundary } from '../../packages/core/entities.js';
import { sender, recipient } from '../../packages/core/connections.js';
import type { Snapshot } from '../../packages/core/types.js';

// Index loaded evidence to decide which account histories to request next.
// Discovery only schedules reads. The path finder verifies chronology and assets separately.
export function historyCandidates(
  s: Snapshot,
  endpoints: string[],
  depth: number,
  from: number,
  through: number,
) {
  const result = new Set(endpoints);
  if (!depth) return [...result];
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  const authorities = new Set<string>();
  const link = (index: Map<string, Set<string>>, a: string, b: string) => {
    const peers = index.get(a);
    if (peers) peers.add(b);
    else index.set(a, new Set([b]));
  };
  for (const tx of s.transactions) {
    if (tx.failed || tx.time === null || tx.time < from || tx.time > through) continue;
    for (const action of tx.actions) {
      if (action.accounts.programAuthority) authorities.add(action.accounts.programAuthority);
    }
    for (const event of tx.events) {
      if (event.kind !== 'transfer' || event.amount === '0') continue;
      const a = sender(event),
        b = recipient(event);
      if (a === b) continue;
      link(outgoing, a, b);
      link(incoming, b, a);
    }
  }
  for (const index of [outgoing, incoming]) {
    const seen = new Set(endpoints);
    let layer = endpoints;
    for (let n = 0; n < depth && layer.length; n++) {
      const next: string[] = [];
      for (const wallet of layer)
        for (const peer of index.get(wallet) ?? []) {
          if (seen.has(peer)) continue;
          seen.add(peer);
          if (
            authorities.has(peer) ||
            serviceBoundary(s, peer) ||
            !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(peer)
          )
            continue;
          next.push(peer);
          result.add(peer);
        }
      layer = next;
    }
  }
  return [...result];
}

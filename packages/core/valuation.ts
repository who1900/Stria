import type { Snapshot, Event } from './types.js';
export function usdValue(s: Pick<Snapshot, 'prices'>, e: Event, current = false) {
  const time = current ? Date.now() / 1000 : e.time;
  if (!time) return null;
  const p = s.prices
    .filter(
      (p) =>
        p.mint === e.asset.mint &&
        p.status === 'available' &&
        p.observedAt !== null &&
        Math.abs(p.observedAt - time) <= 3600,
    )
    .sort((a, b) => Math.abs(a.observedAt! - time) - Math.abs(b.observedAt! - time))[0];
  return p?.price == null ? null : (Number(e.amount) / 10 ** e.asset.decimals) * p.price;
}

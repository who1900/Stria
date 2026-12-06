import type { Model } from './types.js';
export type Lot = { amount: bigint; tracked: bigint };
export function spend(s: { lots: Lot[] }, n: bigint, total: bigint, model: Model) {
  if (model === 'HAIRCUT') {
    const balance = total,
      tracked = s.lots.reduce((n, l) => n + l.tracked, 0n),
      out = balance ? (tracked * n) / balance : 0n;
    s.lots = balance === n ? [] : [{ amount: balance - n, tracked: tracked - out }];
    return out;
  }
  let left = n,
    tracked = 0n;
  while (left > 0n) {
    const i = model === 'FIFO' ? 0 : s.lots.length - 1,
      l = s.lots[i];
    if (!l) throw new Error('Allocation underflow');
    const used = left < l.amount ? left : l.amount,
      t = (l.tracked * used) / l.amount;
    l.amount -= used;
    l.tracked -= t;
    left -= used;
    tracked += t;
    if (!l.amount) s.lots.splice(i, 1);
  }
  return tracked;
}

// SyncNative turns all spendable excess into WSOL. The oldest native
// funding remains locked as the reserve, independent of attribution model.
export function wrapPrincipal(s: { lots: Lot[] }, amount: bigint, total: bigint) {
  let locked = total - amount,
    tracked = 0n;
  const keep: Lot[] = [];
  for (const lot of s.lots) {
    const n = locked < lot.amount ? locked : lot.amount;
    const t = n === lot.amount ? lot.tracked : (n * lot.tracked) / lot.amount;
    if (n) keep.push({ amount: n, tracked: t });
    tracked += lot.tracked - t;
    locked -= n;
  }
  s.lots = keep;
  return tracked;
}

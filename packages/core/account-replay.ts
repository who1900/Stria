import { z } from 'zod';
import { WSOL, type Event, type NormalizedTransaction } from './types.js';
import { creditMint, debitMint } from './asset-sources.js';
import { spend, wrapPrincipal, type Lot } from './lots.js';
import type { Ledger } from './reverse-amounts.js';
const raw = z.string().regex(/^\d{1,30}$/);
export const accountSchema = z.object({
  before: raw.optional(),
  slot: z.number().optional(),
  index: z.number().nullable().optional(),
  openings: z.record(z.string(), raw),
  details: z
    .array(
      z.object({
        at: z.number().int().nonnegative(),
        kind: z.enum(['fee', 'tip', 'rent', 'close', 'wrap', 'unwrap']),
        account: z.string().max(128),
        signature: z.string().max(128),
        slot: z.number().int().optional(),
        verifiedReturn: z.boolean().optional(),
        failed: z.boolean().optional(),
      }),
    )
    .max(50000),
});
// Replay one exact account, in reverse execution order, including failed fees.
// Native backing belongs to the WSOL lots. Only the reserve remains in SOL.
export function appendAccount(l: Ledger, p: Event, ids: Set<string>, tx: NormalizedTransaction) {
  const a = l.account!,
    mint = debitMint(p),
    address = p.source;
  const b = tx.balances.find((x) => x.account === address && x.asset.mint === mint);
  const w =
    mint === 'SOL'
      ? tx.balances.find((x) => x.account === address && x.asset.mint === WSOL)
      : undefined;
  const ops = tx.events.flatMap((e) => {
    const out = e.source === address && debitMint(e) === mint,
      into = e.target === address && creditMint(e) === mint;
    return out === into || !BigInt(e.amount) ? [] : [{ e, n: BigInt(e.amount) * (out ? -1n : 1n) }];
  });
  if (!b && !ops.length) return;
  if (!b) throw Error('Missing account balance for ' + tx.signature.slice(0, 8));
  if (
    a.slot != null &&
    (tx.slot > a.slot ||
      (tx.slot === a.slot && (a.index == null || tx.index == null || tx.index >= a.index)))
  )
    throw Error('Unresolved order within a slot.');
  a.slot = tx.slot;
  a.index = tx.index;
  const pre = BigInt(b.pre) - BigInt(w?.pre ?? 0),
    post = BigInt(b.post) - BigInt(w?.post ?? 0);
  if (
    pre < 0n ||
    post < 0n ||
    pre + ops.reduce((v, x) => v + x.n, 0n) !== post ||
    (a.before != null && BigInt(a.before) !== post)
  )
    throw Error('Account history does not reconcile at ' + tx.signature.slice(0, 8));
  let balance = post;
  for (const { e, n } of ops.reverse()) {
    balance -= n;
    if (balance < 0n || e.kind === 'adjustment' || e.warning)
      throw Error('Unresolved account movement at ' + tx.signature.slice(0, 8));
    if (!l.hits.length && e.id !== p.id) continue;
    const at = l.changes.length;
    if (e.id === p.id || ids.has(e.id)) {
      if ((e.id === p.id) !== n < 0n) throw Error('Unexpected payment direction.');
      l.hits.push({ id: e.id, index: at });
      a.openings[e.id] = String(balance);
    }
    const kind = e.kind;
    if (
      kind === 'fee' ||
      kind === 'tip' ||
      kind === 'rent' ||
      kind === 'close' ||
      kind === 'wrap' ||
      kind === 'unwrap'
    )
      a.details.push({
        at,
        kind,
        account: n < 0n ? e.target : e.source,
        signature: e.signature,
        slot: tx.slot,
        failed: tx.failed || undefined,
      });
    l.changes.push(String(n));
  }
  a.before = String(pre);
}
export function throughAccount(
  l: Ledger,
  e: Event,
  tag: bigint,
  model: 'FIFO' | 'LIFO' | 'Haircut',
) {
  const a = l.account!,
    hit = l.hits.find((h) => h.id === e.id);
  if (!l.done || !hit || a.openings[e.id] == null || l.changes[hit.index] !== e.amount) return null;
  return replayReceipts(l, hit.index, BigInt(a.openings[e.id]), new Map([[hit.index, tag]]), model);
}
// Replay the union once. Adding separately rounded Haircut results can create
// or lose units. A refund restores the previous tag, never a second copy.
export function replayReceipts(
  l: Ledger,
  start: number,
  opening: bigint,
  tags: ReadonlyMap<number, bigint>,
  model: 'FIFO' | 'LIFO' | 'Haircut',
) {
  const first = BigInt(l.changes[start]);
  let total = opening + first;
  const state = {
    lots: [
      { amount: opening, tracked: 0n },
      { amount: first, tracked: tags.get(start) ?? 0n },
    ].filter((x) => x.amount > 0n) as Lot[],
  };
  const info = new Map(l.account?.details.map((x) => [x.at, x]));
  // Follow reserve held outside the wallet until the matching account closes.
  const reserves = new Map<string, { amount: bigint; tracked: bigint; signature: string }>();
  for (let i = start - 1; i >= 0; i--) {
    const n = BigInt(l.changes[i]),
      op = info.get(i);
    if (total + n < 0n) return null;
    if (n < 0n) {
      const t =
        op?.kind === 'wrap'
          ? wrapPrincipal(state, -n, total)
          : spend(state, -n, total, model === 'Haircut' ? 'HAIRCUT' : model);
      if (!i) return t;
      if (op?.kind === 'rent') {
        if (reserves.has(op.account)) return null;
        reserves.set(op.account, { amount: -n, tracked: t, signature: op.signature });
      }
    } else {
      const refund = op?.kind === 'close' ? reserves.get(op.account) : undefined;
      if (
        refund &&
        refund.tracked &&
        (refund.amount !== n || (refund.signature !== op?.signature && !op?.verifiedReturn))
      )
        return null;
      if (refund && op) reserves.delete(op.account);
      state.lots.push({ amount: n, tracked: refund?.tracked ?? tags.get(i) ?? 0n });
    }
    total += n;
  }
  return null;
}

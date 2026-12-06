import { creditMint, debitMint } from './asset-sources.js';
import { accountSchema, throughAccount, replayReceipts } from './account-replay.js';
import { conversion } from './reverse-trace.js';
import { z } from 'zod';
import { formatAmount, type Snapshot, type Event } from './types.js';
const id = z.string().min(1).max(256);
export const ledgerSchema = z.object({
  id,
  account: accountSchema.optional(),
  swap: z.object({ protocol: z.string().max(160), inputs: z.array(id).max(8) }).optional(),
  changes: z.array(z.string().regex(/^-?\d{1,30}$/)).max(50000),
  hits: z.array(z.object({ id, index: z.number().int().nonnegative() })).max(1600),
  pages: z.number().int().nonnegative(),
  cursor: z.string().max(1024).optional(),
  last: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  lastSig: id.optional(),
  done: z.boolean(),
  error: z.string().max(300).optional(),
});
export const ledgersSchema = z.array(ledgerSchema).max(400);
export type Ledger = z.infer<typeof ledgerSchema>;
export const models = ['LIFO', 'FIFO', 'Haircut'] as const;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
// One tagged receipt between older inventory and subsequent inflows. Split a
// partially tagged lot at each spend using the same integer rule as forward tracing.
export function deliver(
  older: bigint,
  lot: bigint,
  tag: bigint,
  changes: bigint[],
  payment: bigint,
  model: (typeof models)[number],
) {
  let newer = 0n,
    total = older + lot;
  if (older < 0n || tag < 0n || tag > lot) return null;
  for (const [i, x] of [...changes, -payment].entries()) {
    if (x >= 0n) {
      newer += x;
      total += x;
      continue;
    }
    let n = -x;
    if (n > total) return null;
    let out = 0n;
    if (model === 'Haircut') out = (tag * n) / total;
    else {
      const first = min(n, model === 'FIFO' ? older : newer);
      if (model === 'FIFO') older -= first;
      else newer -= first;
      n -= first;
      const used = min(n, lot);
      if (used) out = (tag * used) / lot;
      lot -= used;
      n -= used;
      if (model === 'FIFO') newer -= n;
      else older -= n;
    }
    if (i === changes.length) return out;
    total += x;
    tag -= out;
  }
  return null;
}
export function branches(s: Snapshot) {
  const links = new Map<string, Set<string>>();
  for (const step of s.view.reverseTrace?.steps ?? []) {
    if (!step.credits.length) continue;
    const ids = links.get(step.id) ?? new Set<string>();
    step.credits.forEach((id) => ids.add(id));
    links.set(step.id, ids);
  }
  return links;
}
export function inventory(s: Snapshot) {
  const events = new Map<string, Event>(),
    tx = new Map(s.transactions.map((t) => [t.signature, t]));
  for (const t of s.transactions) if (!t.failed) for (const e of t.events) events.set(e.id, e);
  function balance(e: Event, account: string) {
    return tx
      .get(e.signature)
      ?.balances.find((b) => b.account === account && b.asset.id === e.asset.id);
  }
  return { events, balance, tx };
}
export function contributions(s: Snapshot) {
  const labels = new Map<string, string>(),
    run = s.view.reverseTrace;
  if (!run || !s.view.reverseLedgers?.length) return labels;
  const { events, balance, tx } = inventory(s),
    root = events.get(run.start);
  if (!root) return labels;
  const fmt = (n: bigint) => formatAmount(String(n), root.asset.decimals, root.asset.decimals);
  labels.set(root.id, 'Target · ' + fmt(BigInt(root.amount)) + ' ' + root.asset.symbol);
  const parents = new Map<string, string[]>();
  for (const [p, ids] of branches(s))
    for (const id of ids) parents.set(id, [...(parents.get(id) ?? []), p]);
  const ledgers = new Map(s.view.reverseLedgers.map((l) => [l.id, l]));
  for (const id of parents.keys()) {
    const source = events.get(id);
    if (!source) continue;
    const values = models.map((model) => {
      let e: Event = source,
        tag = BigInt(e.amount),
        bounded = false;
      const seen = new Set<string>();
      while (e.id !== root.id) {
        const ps = parents.get(e.id);
        if (ps?.length !== 1 || seen.has(e.id)) return '?';
        seen.add(e.id);
        const p = events.get(ps[0]),
          l = ledgers.get(ps[0]);
        if (!p || !l || l.error) return '?';
        if (l.swap) {
          const t = tx.get(p.signature),
            swap = t && conversion(t, p);
          if (!swap || !swap.inputs.some((x) => x.id === e.id)) return '?';
          const total = swap.inputs.reduce((v, x) => v + BigInt(x.amount), 0n);
          // Forward settlement carries integer remainder across successive outputs.
          // An upper bound may have any remainder, so round it outward.
          const carry = bounded ? total - 1n : (swap.preceding * tag) % total;
          tag = (BigInt(p.amount) * tag + carry) / total;
          e = p;
          continue;
        }
        if (l.account) {
          if (
            e.target !== p.source ||
            creditMint(e) !== debitMint(p) ||
            l.changes[0] !== '-' + p.amount
          )
            return '?';
          const next = throughAccount(l, e, tag, model);
          if (next === null) return '?';
          tag = next;
          e = p;
          continue;
        }
        if (
          !l.hits.some((h) => h.id === p.id) ||
          p.source !== e.target ||
          p.asset.id !== e.asset.id
        )
          return '?';
        const cap = tag;
        const hit = l.hits.find((h) => h.id === e.id);
        let older: bigint, lot: bigint, changes: bigint[];
        if (hit) {
          const b = balance(e, p.source);
          if (!b || hit.index >= l.changes.length) return '?';
          older = BigInt(b.pre);
          lot = BigInt(e.amount);
          changes = l.changes.slice(1, hit.index).reverse().map(BigInt);
        } else {
          // Any older source is a subset of the entire opening inventory.
          // Tagging all of it yields a conservative ceiling even with integer rounding.
          const b = balance(p, p.source);
          if (l.hits.length < 2 || !b || !l.last || e.slot >= l.last[0] || l.done) return '?';
          changes = l.changes.slice(1).reverse().map(BigInt);
          lot = BigInt(b.pre) - changes.reduce((a, b) => a + b, 0n);
          older = 0n;
          tag = model === 'Haircut' ? min(tag, lot) : lot;
          bounded = true;
        }
        const next = deliver(older, lot, tag, changes, BigInt(p.amount), model);
        if (next === null) return '?';
        tag = min(next, cap);
        if (!tag) return bounded ? '0*' : '0';
        e = p;
      }
      return (bounded ? '≤' : '') + fmt(tag);
    });
    labels.set(id, values.map((v, i) => models[i] + ' ' + v).join(' · '));
  }
  return labels;
}

// The boundary is the first hop into the paying account. Deeper receipts
// explain those same units and must never be added to the payment again.
export function sourceBalance(s: Snapshot) {
  const start = s.view.reverseTrace?.start;
  if (!start || !s.view.reverseLedgers?.length) return;
  const { events, tx, balance } = inventory(s),
    p = events.get(start);
  if (!p) return;
  const l = s.view.reverseLedgers.find((x) => x.id === start),
    ids = branches(s).get(start) ?? new Set<string>();
  const total = BigInt(p.amount),
    tags = new Map<number, bigint>();
  let opening: bigint | undefined,
    startIndex = 0,
    converted = false;
  if (l && !l.error) {
    if (l.swap) {
      const t = tx.get(p.signature),
        swap = t && conversion(t, p);
      converted = !!swap && swap.inputs.every((e) => ids.has(e.id));
    } else if (
      (!l.account || l.done) &&
      l.changes[0] === '-' + p.amount &&
      l.hits[0]?.id === start
    ) {
      for (const hit of l.hits) {
        const e = events.get(hit.id);
        if (
          !ids.has(hit.id) ||
          !e ||
          e.target !== p.source ||
          creditMint(e) !== debitMint(p) ||
          l.changes[hit.index] !== e.amount
        )
          continue;
        const pre = l.account ? l.account.openings[e.id] : balance(e, p.source)?.pre;
        if (pre == null) continue;
        tags.set(hit.index, BigInt(e.amount));
        if (hit.index > startIndex) {
          opening = BigInt(pre);
          startIndex = hit.index;
        }
      }
    }
  }
  const extra = new Set(
    s.view
      .reverseTrace!.steps.filter((x) => x.id === start && x.supplemental)
      .flatMap((x) => x.credits),
  );
  const added = [...extra].map((id) => events.get(id)).filter((e) => !!e);
  const largest = added.reduce<Event | undefined>(
    (a, e) => (!a || BigInt(e.amount) > BigInt(a.amount) ? e : a),
    undefined,
  );
  const original = new Map(tags),
    withLargest = new Map(tags);
  for (const hit of l?.hits ?? [])
    if (extra.has(hit.id)) {
      original.delete(hit.index);
      if (hit.id !== largest?.id) withLargest.delete(hit.index);
    }
  const rows = models.map((model) => {
    const replay = (set: Map<number, bigint>) =>
      l && opening !== undefined ? replayReceipts(l, startIndex, opening, set, model) : null;
    const value = converted ? total : replay(tags);
    const explained = value !== null && value >= 0n && value <= total ? value : null;
    const before = largest ? replay(original) : null,
      mid = largest ? replay(withLargest) : null;
    return {
      model,
      explained,
      remaining: explained === null ? null : total - explained,
      before,
      main: mid === null || before === null ? null : mid - before,
      others: mid === null || explained === null ? null : explained - mid,
    };
  });
  return {
    target: p,
    total,
    rows,
    largest,
    extra: added.length,
    count: converted ? ids.size : tags.size,
    selected: ids.size,
    converted,
  };
}

import { z } from 'zod';
import {
  WSOL,
  maxTraceDepth,
  parseAmount,
  type Snapshot,
  type Event,
  type NormalizedTransaction,
} from './types.js';
import { priorCredits, newestCredits, debitMint } from './asset-sources.js';
import { serviceBoundary } from './entities.js';

const id = z.string().min(1).max(256);
const level = z.number().int().min(1).max(maxTraceDepth);
export const reverseOptions = z.object({
  start: id,
  minimum: z
    .string()
    .max(48)
    .regex(/^\d+(\.\d+)?$/)
    .optional(),
  depth: level,
  width: z.number().int().min(1).max(8),
  order: z.enum(['recent', 'largest']),
});
const task = z.object({
  id,
  level,
  cursor: z.string().max(1024).optional(),
  older: z.boolean().optional(),
  pages: z.number().int().min(0).max(12),
});
export const reverseSchema = reverseOptions.extend({
  pending: z.array(task).max(400),
  steps: z
    .array(
      z.object({
        id,
        level,
        supplemental: z.boolean().optional(),
        credits: z.array(id).max(8),
        cursor: z.string().max(1024).optional(),
        reason: z.string().max(500),
      }),
    )
    .max(400),
  receiptScan: z
    .object({
      cursor: z.string().max(1024).optional(),
      finished: z.boolean(),
      scanned: z.number().int().nonnegative(),
    })
    .optional(),
  scanned: z.number().int().nonnegative(),
});
export type ReverseRun = z.infer<typeof reverseSchema>;
export type ReverseOptions = z.infer<typeof reverseOptions>;
export function beginReverse(options: ReverseOptions): ReverseRun {
  return {
    ...options,
    pending: [{ id: options.start, level: 1, pages: 0 }],
    steps: [],
    scanned: 0,
  };
}
// Only cross a conversion when decoded settlement identifies one input asset.
// Do not infer a swap from an exchange label or trace the venue's inventory.
export function conversion(tx: NormalizedTransaction, e: Event) {
  const matches = tx.actions.filter((a) => a.swap?.output.includes(e.id));
  const pools = tx.actions.filter((a) => a.poolSwap?.output === e.id && !a.poolSwap.inferred);
  const a =
    matches.length === 1
      ? matches[0]
      : !matches.length && pools.length === 1
        ? pools[0]
        : undefined;
  if (!a) return;
  const ids = a.swap?.input ?? [a.poolSwap!.input];
  const inputs = tx.events.filter((x) => ids.includes(x.id));
  if (
    !inputs.length ||
    inputs.length !== ids.length ||
    inputs.length > 8 ||
    inputs.some(
      (x) =>
        x.kind !== 'transfer' ||
        x.ordinal >= e.ordinal ||
        x.asset.id !== inputs[0].asset.id ||
        BigInt(x.amount) <= 0n,
    )
  )
    return;
  const outputs = tx.events.filter((x) => a.swap?.output.includes(x.id) ?? x.id === e.id);
  if (outputs.some((x) => x.asset.id !== e.asset.id || inputs.some((i) => i.ordinal >= x.ordinal)))
    return;
  const preceding = outputs
    .filter((x) => x.ordinal < e.ordinal)
    .reduce((n, x) => n + BigInt(x.amount), 0n);
  return { inputs, protocol: a.protocol, preceding };
}
export function boundary(s: Snapshot, tx: NormalizedTransaction, e: Event) {
  if (e.kind === 'mint') return 'Token issuance';
  const swap = conversion(tx, e);
  if (swap) return 'Swap · ' + swap.protocol + ' · proportional conversion at executed amounts';
  if (tx.actions.some((a) => a.swap?.output.includes(e.id) || a.poolSwap?.output === e.id))
    return 'Swap input or execution order unresolved.';
  for (const address of [e.source, e.sourceOwner]) {
    if (!address) continue;
    const service = serviceBoundary(s, address);
    if (service) return 'Service boundary · ' + service.label;
  }
  return undefined;
}
// One durable checkpoint per page. The journal receives selected evidence only.
// Repeated payments from one sender must not use every branch slot.
export function advanceReverse(
  s: Snapshot,
  run: ReverseRun,
  anchor: Event,
  page: NormalizedTransaction[],
  cursor?: string,
  stop?: string,
  records = page.length,
  indexed = false,
) {
  const [current, ...pending] = run.pending;
  if (!current || current.id !== anchor.id || current.level > run.depth)
    throw Error('Invalid reverse trace checkpoint');
  if (cursor && cursor === current.cursor) throw Error('History cursor did not advance');
  const known = new Map(s.transactions.map((t) => [t.signature, t]));
  for (const t of page) if (!known.has(t.signature)) known.set(t.signature, t);
  const { credits, unordered } = stop
    ? { credits: [], unordered: 0 }
    : priorCredits(anchor, current.older ? page : [...known.values()]);
  const hidden = new Set(s.view.hidden),
    excluded = new Set(s.view.hiddenTransactions);
  const root = s.transactions.flatMap((t) => t.events).find((e) => e.id === run.start);
  const unit = (e: Event) => (e.asset.mint === WSOL ? 'SOL' : e.asset.mint);
  const minimum =
    root && unit(root) !== unit(anchor)
      ? 0n
      : BigInt(parseAmount(run.minimum ?? '0', anchor.asset.decimals));
  const { available } = continuousCredits(anchor, credits, known);
  const eligible = available.filter(
    (e) =>
      BigInt(e.amount) >= minimum &&
      !excluded.has(e.signature) &&
      ![e.source, e.target, e.sourceOwner, e.targetOwner].some((x) => x && hidden.has(x)),
  );
  if (run.order === 'largest')
    eligible.sort((a, b) =>
      a.amount === b.amount ? newestCredits(a, b) : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1,
    );
  const senders = new Set<string>(),
    chosen: Event[] = [];
  for (const e of eligible) {
    const sender = ['unwrap', 'wrap', 'close', 'rent'].includes(e.kind)
      ? e.id
      : (e.sourceOwner ?? e.source);
    if (senders.has(sender)) continue;
    senders.add(sender);
    chosen.push(e);
    if (chosen.length === run.width) break;
  }
  const tx = known.get(anchor.signature);
  const swap = tx && conversion(tx, anchor);
  if (swap) chosen.splice(0, chosen.length, ...swap.inputs);
  const scanned = run.scanned + records;
  if (!stop && !chosen.length && cursor && current.pages < 11) {
    return {
      run: {
        ...run,
        scanned,
        pending: [{ ...current, cursor, pages: current.pages + 1 }, ...pending],
      },
      chosen,
      added: [],
    };
  }
  const seen = new Set([
    run.start,
    ...run.steps.flatMap((x) => x.credits),
    ...pending.map((x) => x.id),
  ]);
  const added: NormalizedTransaction[] = [];
  const saved = new Set(s.transactions.map((t) => t.signature));
  for (const e of chosen) {
    if (!saved.has(e.signature)) {
      added.push(known.get(e.signature)!);
      saved.add(e.signature);
    }
    if (current.level < run.depth && !seen.has(e.id)) {
      pending.push({ id: e.id, level: current.level + 1, pages: 0 });
      seen.add(e.id);
    }
  }
  const reason =
    stop ??
    [
      chosen.length
        ? chosen.length + ' earlier credits selected'
        : 'No eligible earlier credits found',
      indexed ? 'Incoming index · checked against instructions' : 'Account history',
      cursor ? 'Older pages remain' : 'Last available page',
      unordered ? unordered + ' unordered in same slot excluded' : '',
      credits.length > available.length ? 'Excluded credits before a recorded zero balance' : '',
      available.length > eligible.length ? 'Filters applied' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  const steps = [
    ...run.steps,
    {
      id: anchor.id,
      level: current.level,
      credits: chosen.map((e) => e.id),
      cursor,
      reason: reason.slice(0, 500),
    },
  ];
  return { run: { ...run, scanned, pending, steps }, chosen, added };
}

export function resumeOlder(run: ReverseRun, index: number): ReverseRun {
  const step = run.steps[index];
  if (!step?.cursor) throw Error('No earlier page for this branch');
  return {
    ...run,
    steps: run.steps.map((v, i) =>
      i === index
        ? {
            ...v,
            cursor: undefined,
            reason: v.reason.replace('Older pages remain', 'Continued below'),
          }
        : v,
    ),
    pending: [
      { id: step.id, level: step.level, cursor: step.cursor, pages: 0, older: true },
      ...run.pending,
    ],
  };
}

function continuousCredits(
  anchor: Event,
  credits: Event[],
  known: Map<string, NormalizedTransaction>,
) {
  // A recorded zero breaks continuity even if history between observations is sparse.
  // Within a slot with unknown ordering, never infer which transaction came first.
  const mint = debitMint(anchor);
  const zeros: { slot: number; index: number | null; signature: string; after: boolean }[] = [];
  for (const t of known.values()) {
    const same = t.signature === anchor.signature;
    if (
      !same &&
      !(
        t.slot < anchor.slot ||
        (t.slot === anchor.slot &&
          t.index != null &&
          anchor.transactionIndex != null &&
          t.index < anchor.transactionIndex)
      )
    )
      continue;
    const b = t.balances.find((b) => b.account === anchor.source && b.asset.mint === mint);
    if (!b) continue;
    const after = !same && b.post === '0';
    if (after || b.pre === '0')
      zeros.push({ slot: t.slot, index: t.index, signature: t.signature, after });
  }
  const available = credits.filter(
    (e) =>
      !zeros.some((z) =>
        z.signature === e.signature
          ? z.after
          : z.slot > e.slot ||
            (z.slot === e.slot &&
              z.index != null &&
              e.transactionIndex != null &&
              z.index > e.transactionIndex),
      ),
  );
  return { available, zeros };
}
// Supplement only the target's incoming layer. Keep every previously selected
// path and ignore amount and sender limits, but respect explicit exclusions.
export function supplement(
  s: Snapshot,
  anchor: Event,
  page: NormalizedTransaction[],
  cursor?: string,
) {
  const run = s.view.reverseTrace!;
  const known = new Map([...page, ...s.transactions].map((t) => [t.signature, t]));
  const { credits, unordered } = priorCredits(anchor, page);
  const { available, zeros } = continuousCredits(anchor, credits, known);
  const pageIds = new Set(page.map((t) => t.signature));
  const zero = zeros.some((z) => pageIds.has(z.signature));
  const seen = new Set(run.steps.filter((x) => x.id === anchor.id).flatMap((x) => x.credits));
  const excluded = new Set(s.view.hiddenTransactions),
    hidden = new Set(s.view.hidden);
  const selected = available.filter(
    (e) =>
      !seen.has(e.id) &&
      !excluded.has(e.signature) &&
      ![e.source, e.target, e.sourceOwner, e.targetOwner].some((x) => x && hidden.has(x)) &&
      !(
        e.kind === 'close' &&
        known
          .get(e.signature)
          ?.events.some(
            (x) =>
              x.kind === 'rent' &&
              x.source === anchor.source &&
              x.target === e.source &&
              x.amount === e.amount,
          )
      ),
  );
  if (run.steps.length + Math.ceil(selected.length / 8) > 400)
    throw Error('Source limit reached. Narrow the investigation.');
  for (let i = 0; i < selected.length; i += 8)
    run.steps.push({
      id: anchor.id,
      level: 1,
      supplemental: true,
      credits: selected.slice(i, i + 8).map((e) => e.id),
      reason: 'Additional direct receipts, including small and repeated payments.',
    });
  const scanned = (run.receiptScan?.scanned ?? 0) + page.length;
  run.receiptScan = { scanned, finished: zero || !cursor, cursor: zero ? undefined : cursor };
  run.scanned += page.length;
  if (unordered) throw Error('Cannot establish the order of receipts in the payment slot.');
  if (selected.length)
    s.view.reverseLedgers = s.view.reverseLedgers?.filter((l) => l.id !== anchor.id);
  const saved = new Set(s.transactions.map((t) => t.signature));
  const added = [...new Set(selected.map((e) => e.signature))]
    .filter((sig) => !saved.has(sig))
    .map((sig) => known.get(sig)!);
  s.transactions.push(...added);
  s.view.pinnedEvents = [
    ...new Set([...(s.view.pinnedEvents ?? []), ...selected.map((e) => e.id)]),
  ];
  return added;
}

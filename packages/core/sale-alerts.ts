import { calculate } from './trace.js';
import { follows, recipient, sender } from './flow-analysis.js';
import {
  ordered,
  WSOL,
  type Event,
  type Snapshot,
  type NormalizedTransaction,
  type Model,
} from './types.js';
const pump = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const saleModels: Model[] = ['LIFO', 'FIFO', 'HAIRCUT'];
const quote = (mint: string) =>
  ['SOL', WSOL, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'].includes(mint);

export function decodedSales(tx: NormalizedTransaction[]) {
  const sales = [];
  for (const t of ordered(tx)) {
    if (t.failed) continue;
    const byId = new Map(t.events.map((e) => [e.id, e]));
    for (const a of t.actions) {
      if (!a.swap || a.swap.input.length !== 1 || a.swap.output.length !== 1) continue;
      const sold = byId.get(a.swap.input[0]),
        received = byId.get(a.swap.output[0]);
      if (
        !sold ||
        !received ||
        !quote(received.asset.mint) ||
        sold.asset.mint === WSOL ||
        sold.asset.mint === 'SOL' ||
        sender(sold) !== a.swap.owner ||
        recipient(received) !== a.swap.owner ||
        BigInt(sold.amount) <= 0n ||
        BigInt(received.amount) <= 0n
      )
        continue;
      sales.push({ tx: t, action: a, sold, received, owner: a.swap.owner });
    }
  }
  return sales;
}
export type Sale = ReturnType<typeof decodedSales>[number];
function earlier(t: NormalizedTransaction, u: NormalizedTransaction) {
  return (
    t.slot < u.slot ||
    (t.slot === u.slot && t.index != null && u.index != null && t.index < u.index)
  );
}
// Pre-balance is per token account. Include preceding moves in the sale transaction.
function inventory(s: Sale) {
  const e = s.sold,
    b = s.tx.balances.find((b) => b.account === e.source && b.asset.id === e.asset.id);
  if (!b) return;
  const delta = (n: bigint, x: Event) =>
    n +
    (x.target === e.source ? BigInt(x.amount) : 0n) -
    (x.source === e.source ? BigInt(x.amount) : 0n);
  const changes = s.tx.events.filter(
    (x) => x.asset.id === e.asset.id && (x.source === e.source || x.target === e.source),
  );
  if (changes.reduce(delta, BigInt(b.pre)) !== BigInt(b.post)) return;
  return changes.filter((x) => x.ordinal < e.ordinal).reduce(delta, BigInt(b.pre));
}
function declaredCreator(t: NormalizedTransaction, mint: string) {
  for (const a of t.actions) {
    if (
      a.program !== pump ||
      !['create', 'create_v2'].includes(a.instruction) ||
      a.accounts.mint !== mint
    )
      continue;
    const event = t.actions.find(
      (x) =>
        x.program === pump &&
        x.instruction === 'CreateEvent' &&
        x.args.mint === mint &&
        x.args.user === a.accounts.user &&
        x.path.split('.')[0] === a.path.split('.')[0],
    );
    if (!event) continue;
    if (a.args.creator && event.args.creator && a.args.creator !== event.args.creator) continue;
    return { action: a, owner: event.args.creator ?? a.args.creator ?? event.args.user };
  }
}
function estimates(s: Snapshot, e: Event) {
  return saleModels.map((model) =>
    calculate({ ...s, model, rootEventId: e.id, rootAmount: e.amount }),
  );
}
// Walk account-to-account links in execution order. An owner match cannot join two token accounts.
function reachable(edges: Event[], endpoint: Event, reverse: boolean) {
  const seen = new Map<string, Event[]>(),
    linked = new Set<string>();
  seen.set(reverse ? endpoint.source : endpoint.target, [endpoint]);
  for (const e of edges) {
    const from = reverse ? e.target : e.source,
      to = reverse ? e.source : e.target;
    if (!seen.get(from)?.some((p) => (reverse ? follows(e, p) : follows(p, e)))) continue;
    linked.add(e.id);
    const known = seen.get(to) ?? [];
    if (!known.some((p) => (reverse ? follows(e, p) : follows(p, e)))) {
      known.push(e);
      seen.set(to, known);
    }
  }
  return linked;
}
export function upstreamTransfers(t: NormalizedTransaction, assetId: string) {
  if (t.failed) return [];
  const boundaries = new Set(
    t.actions
      .filter((a) => a.kind === 'swap' || a.kind === 'bridge')
      .flatMap((a) => [a.id, ...a.eventIds]),
  );
  return t.events.filter(
    (e) =>
      e.kind === 'transfer' &&
      e.asset.id === assetId &&
      e.source !== e.target &&
      BigInt(e.amount) > 0n &&
      !boundaries.has(e.id) &&
      !boundaries.has(e.actionId ?? ''),
  );
}
export function saleAlerts(s: Snapshot) {
  const txs = ordered(s.transactions).filter((t) => !t.failed);

  const creators = txs.filter((t) =>
    t.actions.some(
      (a) => a.program === pump && (a.instruction === 'create' || a.instruction === 'create_v2'),
    ),
  );
  const issuanceByAsset = new Map<string, { tx: NormalizedTransaction; mint: Event }[]>();
  for (const tx of txs) {
    for (const mint of tx.events) {
      if (
        mint.kind !== 'mint' ||
        BigInt(mint.amount) <= 0n ||
        tx.initializedMints?.includes(mint.asset.mint)
      )
        continue;
      const rows = issuanceByAsset.get(mint.asset.id);
      if (rows) rows.push({ tx, mint });
      else issuanceByAsset.set(mint.asset.id, [{ tx, mint }]);
    }
  }
  const alerts = [];
  for (const sale of decodedSales(txs)) {
    const { sold, tx } = sale;
    const mints =
      issuanceByAsset
        .get(sold.asset.id)
        ?.filter((row) => (row.tx === tx || earlier(row.tx, tx)) && follows(row.mint, sold)) ?? [];
    if (!creators.length && !mints.length) continue;
    const balance = inventory(sale);
    const creator =
      balance !== undefined && balance > 0n && BigInt(sold.amount) * 5n >= balance
        ? creators
            .filter((t) => t === tx || earlier(t, tx))
            .map((t) => declaredCreator(t, sold.asset.mint))
            .find((c) => c?.owner === sale.owner)
        : undefined;
    if (!mints.length) {
      if (creator)
        alerts.push({
          ...sale,
          creator: creator.action,
          balance: balance?.toString(),
          issuance: [],
        });
      continue;
    }
    const prior = txs.filter((t) => earlier(t, tx));
    const transfers = [...prior, tx]
      .flatMap((t) => upstreamTransfers(t, sold.asset.id))
      .filter((e) => follows(e, sold));
    const reachesSale = reachable([...transfers].reverse(), sold, true);
    const ancestors = transfers.filter((e) => reachesSale.has(e.id));
    const issuance: {
      hops: { event: Event; amounts: string[] }[];
      proceeds: string[];
      event: Event;
      priorSignature: string;
      amounts: string[];
      uncertain: boolean;
    }[] = [];
    for (const { tx: t, mint } of mints) {
      const previous =
        txs.find(
          (p) =>
            (p.signature === t.signature || earlier(p, t)) &&
            p.balances.some((b) => b.asset.id === mint.asset.id && BigInt(b.pre) > 0n),
        ) ??
        prior.find(
          (p) =>
            earlier(p, t) &&
            p.events.some((e) => e.asset.id === mint.asset.id && BigInt(e.amount) > 0n),
        );
      if (!previous) continue;
      const possible = ancestors.filter((e) => follows(mint, e));
      const forward = reachable(possible, mint, false);
      const hops = possible.filter((e) => forward.has(e.id));
      if (mint.target !== sold.source && !hops.some((e) => e.target === sold.source)) continue;
      forward.add(sold.id);
      // Preserve real pre/post balances and all same-asset debits. Excluded paths cannot
      // reintroduce attributed units via a pool withdrawal, a different mint or a service swap.
      const ledger = [...prior, tx]
        .filter((p) => p.slot >= mint.slot)
        .map((p) => ({
          ...p,
          actions: [],
          balances: p.balances.filter((b) => b.asset.id === mint.asset.id),
          events: p.events.filter((e) => e.asset.id === mint.asset.id),
        }));
      const results = saleModels.map((model) =>
        calculate(
          { ...s, transactions: ledger, model, rootEventId: mint.id, rootAmount: mint.amount },
          sold.id,
          forward,
        ),
      );
      const allocations = results.map((r) => r.allocations[sold.id]);
      if (!allocations.some((a) => BigInt(a?.amount ?? 0) > 0n)) continue;
      const paths = results.map((r, i) => {
        if (BigInt(allocations[i]?.amount ?? 0) === 0n) return new Set<string>();
        const positive = hops.filter((e) => BigInt(r.allocations[e.id]?.amount ?? 0) > 0n);
        const connected = reachable(positive, mint, false);
        return reachable(positive.filter((e) => connected.has(e.id)).reverse(), sold, true);
      });
      issuance.push({
        event: mint,
        hops: hops
          .map((event) => ({
            event,
            amounts: results.map((r) => r.allocations[event.id]?.amount ?? '0'),
          }))
          .filter((h) => paths.some((p) => p.has(h.event.id))),
        proceeds: allocations.map((a) =>
          String((BigInt(sale.received.amount) * BigInt(a?.amount ?? 0)) / BigInt(sold.amount)),
        ),
        priorSignature: previous.signature,
        amounts: allocations.map((a) => a?.amount ?? '0'),
        uncertain: allocations.some((a) => a?.status === 'uncertain'),
      });
    }
    if (creator || issuance.length)
      alerts.push({ ...sale, creator: creator?.action, balance: balance?.toString(), issuance });
  }
  return alerts;
}
export type SaleAlert = ReturnType<typeof saleAlerts>[number];
export function saleOutflows(s: Snapshot, sale: Sale, issuanceShare?: string[]) {
  return receiptOutflows(s, sale.received, issuanceShare);
}

export function receiptOutflows(s: Snapshot, received: Event, issuanceShare?: string[]) {
  const owner = recipient(received);
  const payments = ordered(s.transactions)
    .filter((t) => !t.failed)
    .flatMap((t) => t.events)
    .filter(
      (e) =>
        follows(received, e) &&
        ['transfer', 'tip'].includes(e.kind) &&
        sender(e) === owner &&
        recipient(e) !== owner &&
        (e.asset.id === received.asset.id ||
          ([WSOL, 'SOL'].includes(e.asset.mint) && [WSOL, 'SOL'].includes(received.asset.mint))) &&
        BigInt(e.amount) > 0n,
    );
  if (!payments.length) return [];
  const results = issuanceShare
    ? saleModels.map((model, i) =>
        BigInt(issuanceShare[i]) > 0n
          ? calculate({ ...s, model, rootEventId: received.id, rootAmount: issuanceShare[i] })
          : undefined,
      )
    : estimates(s, received);
  return payments.map((event) => ({
    event,
    amounts: results.map((r) => r?.allocations[event.id]?.amount ?? '0'),
    uncertain: results.some((r) => r?.allocations[event.id]?.status === 'uncertain'),
    reasons: [...new Set(results.flatMap((r) => r?.allocations[event.id]?.reason ?? []))],
  }));
}

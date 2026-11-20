import { accountLabel } from './entities.js';
import { directIncident } from './incidents.js';
import { calculate } from './trace.js';
import {
  SOL,
  assetKey,
  ordered,
  type Asset,
  type Event,
  type Model,
  type Snapshot,
} from './types.js';

export const models = ['LIFO', 'FIFO', 'HAIRCUT'] as const;
export type Amounts = Record<Model, bigint>;
const amounts = (): Amounts => ({ LIFO: 0n, FIFO: 0n, HAIRCUT: 0n });

export function fundOutcome(s: Snapshot) {
  const results = Object.fromEntries(
    models.map((model) => [model, calculate({ ...s, model })]),
  ) as Record<Model, ReturnType<typeof calculate>>;
  const transactions = ordered(s.transactions);
  const events = transactions.flatMap((tx) => tx.events);
  const root = events.find((e) => e.id === s.rootEventId);
  if (!root) throw new Error('Select an origin transfer first');
  const owners = new Map<string, string>();
  const evidence = new Map<string, Event[]>();
  const boundaries: { event: Event; label: string }[] = [];
  let firstDifference: Event | undefined;
  for (const tx of transactions) {
    for (const b of tx.balances) if (b.owner) owners.set(assetKey(b.account, b.asset), b.owner);
    for (const e of tx.events) {
      const values = models.map((m) => BigInt(results[m].allocations[e.id]?.amount ?? 0));
      if (values.every((v) => v === 0n)) continue;
      if (!firstDifference && values.some((v) => v !== values[0])) firstDifference = e;
      for (const key of new Set([
        assetKey(e.source, e.kind === 'wrap' ? SOL : e.asset),
        assetKey(e.target, e.kind === 'unwrap' ? SOL : e.asset),
      ])) {
        const list = evidence.get(key);
        if (list) list.push(e);
        else evidence.set(key, [e]);
      }
      const action = tx.actions.find((a) => a.id === e.actionId || a.eventIds.includes(e.id));
      if (
        action?.bridge ||
        action?.swap?.input.includes(e.id) ||
        action?.swap?.output.includes(e.id)
      )
        boundaries.push({
          event: e,
          label: action.protocol + (action.bridge ? ' · bridge, source side' : ' · swap'),
        });
    }
  }
  type Row = {
    account: string;
    owner: string;
    asset: Asset;
    values: Amounts;
    uncertain: Set<Model>;
    category: string;
    label?: string;
    events: Event[];
  };
  const rows = new Map<string, Row>();
  for (const m of models)
    for (const b of results[m].balances) {
      const key = assetKey(b.account, b.asset);
      const owner = owners.get(key) ?? b.account;
      const label = accountLabel(s, b.account) ?? accountLabel(s, owner);
      const row = rows.get(key) ?? {
        account: b.account,
        owner,
        asset: b.asset,
        values: amounts(),
        uncertain: new Set<Model>(),
        category:
          b.account === 'system:network-fee'
            ? 'Network fees'
            : b.account === 'system:burn'
              ? 'Burned'
              : b.account.startsWith('withheld:')
                ? 'Withheld fees'
                : label?.category === 'tip'
                  ? 'Tip account'
                  : label && ['cex', 'bridge', 'program'].includes(label.category)
                    ? 'Labelled service'
                    : 'Account balance',
        label: label?.label,
        events: evidence.get(key) ?? [],
      };
      row.values[m] = BigInt(b.tracked);
      if (b.uncertain) row.uncertain.add(m);
      rows.set(key, row);
    }
  const holdings = [...rows.values()].filter((r) => models.some((m) => r.values[m] > 0n));
  type Bucket = { category: string; values: Amounts; uncertain: Set<Model> };
  type Total = {
    asset: Asset;
    values: Amounts;
    buckets: Map<string, Bucket>;
    uncertain: Set<Model>;
    missing: Amounts;
  };
  const totals = new Map<string, Total>();
  const totalFor = (asset: Asset) => {
    let total = totals.get(asset.id);
    if (!total) {
      total = {
        asset,
        values: amounts(),
        buckets: new Map(),
        uncertain: new Set(),
        missing: amounts(),
      };
      totals.set(asset.id, total);
    }
    return total;
  };
  for (const row of holdings) {
    const total = totalFor(row.asset);
    const covered = s.coverage.some(
      (c) =>
        [row.owner, row.account].includes(c.address) &&
        c.status === 'complete' &&
        c.fromSlot <= root.slot &&
        c.toSlot >= s.cutoffSlot,
    );
    const category =
      row.category === 'Account balance' && !covered
        ? 'Accounts outside full coverage'
        : row.category;
    const bucket = total.buckets.get(category) ?? {
      category,
      values: amounts(),
      uncertain: new Set<Model>(),
    };
    for (const m of models) {
      total.values[m] += row.values[m];
      bucket.values[m] += row.values[m];
      if (row.values[m] > 0n && row.uncertain.has(m)) {
        bucket.uncertain.add(m);
        total.uncertain.add(m);
      }
    }
    total.buckets.set(category, bucket);
  }
  for (const m of models)
    for (const gap of results[m].unlocated ?? [])
      totalFor(gap.asset).missing[m] += BigInt(gap.amount);
  const incidentTransfers = events.filter(
    (e) =>
      directIncident(e) &&
      models.some((m) => BigInt(results[m].allocations[e.id]?.amount ?? 0) > 0n),
  );
  return {
    root,
    incidentTransfers,
    holdings,
    totals: [...totals.values()],
    firstDifference,
    boundaries,
    results,
  };
}

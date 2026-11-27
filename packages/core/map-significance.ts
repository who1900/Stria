import { recipient, returnRoutes, sender } from './flow-analysis.js';
import { short, type Event, type Snapshot } from './types.js';
import { usdValue } from './valuation.js';

export type RankedTransfer = { event: Event; usd: number | null; basis: 'usd' | 'asset' };
const rawDescending = (a: string, b: string) =>
  BigInt(a) === BigInt(b) ? 0 : BigInt(a) > BigInt(b) ? -1 : 1;

// Different unpriced assets have no common unit. Keep their rankings in separate mint groups.
export function rankTransfers(s: Snapshot, events: readonly Event[]): RankedTransfer[] {
  const rows: RankedTransfer[] = events.map((event) => {
    const value = usdValue(s, event);
    return { event, usd: value !== null && Number.isFinite(value) ? value : null, basis: 'asset' };
  });
  const acrossAssets = new Set(events.map((e) => e.asset.id)).size > 1;
  for (const row of rows) if (acrossAssets && row.usd !== null) row.basis = 'usd';
  return rows.sort((a, b) => {
    if (a.basis !== b.basis) return a.basis === 'usd' ? -1 : 1;
    if (a.basis === 'usd') return b.usd! - a.usd!;
    return (
      a.event.asset.id.localeCompare(b.event.asset.id) ||
      rawDescending(a.event.amount, b.event.amount)
    );
  });
}

function significantTransfers(s: Snapshot, moves: Event[]) {
  const ranked = rankTransfers(s, moves);
  const cohorts = new Map<string, RankedTransfer[]>();
  for (const row of ranked) {
    const key = row.basis === 'usd' ? 'usd' : row.event.asset.id;
    const cohort = cohorts.get(key) ?? [];
    cohort.push(row);
    cohorts.set(key, cohort);
  }
  const large = new Map<string, string>();
  for (const cohort of cohorts.values()) {
    const middle = cohort[Math.floor((cohort.length - 1) / 2)];
    // Rare unpriced tokens can number in the hundreds on a busy map. Their raw amounts
    // become comparable in a single-asset view and remain browsable in Discover.
    if (middle.basis === 'asset' && cohort.length < moves.length / 20) continue;
    const limit = Math.min(3, Math.ceil(cohort.length / 10));
    for (const row of cohort.slice(0, limit)) {
      const next = cohort[limit];
      if (
        next &&
        (row.basis === 'usd' ? row.usd === next.usd : row.event.amount === next.event.amount)
      )
        continue;
      const relative =
        cohort.length >= 3 &&
        (row.usd === null || row.usd >= 1) &&
        (row.basis === 'usd'
          ? row.usd! >= 2 * middle.usd!
          : BigInt(row.event.amount) >= 2n * BigInt(middle.event.amount));
      if (!relative && (row.usd === null || row.usd < 10000)) continue;
      large.set(
        row.event.id,
        (row.basis === 'usd'
          ? 'Large by historical USD value'
          : 'Large within ' + row.event.asset.symbol) +
          (relative
            ? ' · at least 2× the median of ' + cohort.length + ' comparable transfers'
            : ' · at least $10,000 at observation'),
      );
    }
  }
  return large;
}

function assess(s: Snapshot, events: readonly Event[]) {
  const failed = new Set(s.transactions.filter((tx) => tx.failed).map((tx) => tx.signature));
  const hidden = new Set(s.view.hidden);
  const hiddenTx = new Set(s.view.hiddenTransactions);
  const visible = events.filter(
    (e) =>
      !failed.has(e.signature) &&
      !hiddenTx.has(e.signature) &&
      ![e.source, e.target, sender(e), recipient(e)].some((id) => hidden.has(id)),
  );
  const moves = visible.filter(
    (e) => e.kind === 'transfer' && sender(e) !== recipient(e) && BigInt(e.amount) > 0n,
  );
  const origin =
    events.find((e) => e.id === s.rootEventId) ??
    (s.rootEventId &&
      s.transactions.flatMap((tx) => tx.events).find((e) => e.id === s.rootEventId));
  const anchor = s.view.walletAddress ?? (origin ? recipient(origin) : undefined);
  const notes = new Map<string, string>();
  for (const n of s.comments) if (n.eventId && n.text.trim()) notes.set(n.eventId, n.text);
  for (const n of s.view.canvasNotes ?? [])
    if (n.anchor && n.text.trim()) notes.set(n.anchor, n.text);
  const noted = new Map<string, string>();
  for (const e of visible) {
    const note = notes.get(e.id) ?? notes.get(e.signature);
    if (note) noted.set(e.id, note);
  }
  const returns = new Map<string, string>();
  if (
    anchor &&
    moves.some((e) => recipient(e) === anchor) &&
    moves.some((e) => sender(e) === anchor)
  ) {
    const sorted = [...moves].sort(
      (a, b) =>
        a.slot - b.slot ||
        (a.transactionIndex ?? 0) - (b.transactionIndex ?? 0) ||
        a.signature.localeCompare(b.signature) ||
        a.ordinal - b.ordinal,
    );
    for (const e of returnRoutes(s, sorted, anchor).returns)
      returns.set(
        e.id,
        'Observed return to ' + short(anchor) + ' via an earlier outgoing route in the same asset',
      );
  }
  return { anchor, visible, moves, noted, returns, large: significantTransfers(s, moves) };
}
const cache = new WeakMap<Snapshot, WeakMap<readonly Event[], ReturnType<typeof assess>>>();
export function mapSignificance(s: Snapshot, events: readonly Event[]) {
  let byEvents = cache.get(s);
  if (!byEvents) {
    byEvents = new WeakMap();
    cache.set(s, byEvents);
  }
  const found = byEvents.get(events);
  if (found) return found;
  const result = assess(s, events);
  byEvents.set(events, result);
  return result;
}

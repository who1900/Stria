import type { Event, Label, NormalizedTransaction, Snapshot } from './types.js';
import { recipient, screenEvents, sender } from './flow-analysis.js';
import { usdValue } from './valuation.js';

type Sample = Pick<
  Snapshot,
  'id' | 'revision' | 'title' | 'view' | 'rootEventId' | 'labels' | 'prices' | 'coverage'
> & {
  transactions: Pick<NormalizedTransaction, 'signature' | 'failed' | 'events'>[];
};
export interface CaseOpening {
  id: string;
  revision: number;
  title: string;
  total: number;
  coverage: { complete: number; partial: number };
  scope: 'Saved path' | 'Focused movements' | 'Source transfer' | 'Recorded movement';
  scopeCount: number;
  movements: {
    id: string;
    signature: string;
    source: string;
    target: string;
    sourceLabel?: string;
    targetLabel?: string;
    amount: string;
    decimals: number;
    symbol: string;
    kind: Event['kind'];
    time?: number | null;
    mint?: string;
  }[];
}

export function openingEvents(s: Pick<Sample, 'view' | 'rootEventId'>) {
  const path = s.view.connectionPath;
  const pins = s.view.pinnedEvents;
  const focus = pins?.length
    ? [
        ...new Set([
          ...(s.view.focusEvents?.length
            ? s.view.focusEvents
            : s.rootEventId
              ? [s.rootEventId]
              : []),
          ...pins,
        ]),
      ]
    : s.view.focusEvents;
  const scope: CaseOpening['scope'] = path?.length
    ? 'Saved path'
    : focus?.length
      ? 'Focused movements'
      : s.rootEventId
        ? 'Source transfer'
        : 'Recorded movement';
  const ordered = path?.length
    ? path
    : focus?.length
      ? focus
      : s.rootEventId
        ? [s.rootEventId]
        : [];
  return {
    scope,
    count: ordered.length,
    ids: ordered.length > 12 ? [...ordered.slice(0, 6), ...ordered.slice(-6)] : ordered,
  };
}

export function caseOpening(s: Sample, total = s.transactions.length): CaseOpening {
  const { scope, ids, count } = openingEvents(s);
  // Match the full map. Explicitly focused or added movements bypass amount
  // filters, but a later hide still takes precedence over both.
  const pins = new Set([...(s.view.pinnedEvents ?? []), ...(s.view.focusEvents ?? [])]);
  const wanted = new Set<string>(ids),
    hidden = new Set(s.view.hiddenTransactions),
    hiddenAccounts = new Set(s.view.hidden);
  const matched = new Map<string, Event>();
  for (const tx of s.transactions) {
    if (tx.failed || hidden.has(tx.signature)) continue;
    for (const e of tx.events) {
      if (wanted.size ? !wanted.has(e.id) : e.kind !== 'transfer') continue;
      if (
        [e.source, e.target, sender(e), recipient(e)].some((address) => hiddenAccounts.has(address))
      )
        continue;
      if (
        !wanted.size &&
        s.view.walletAddress &&
        (sender(e) === recipient(e) ||
          ![e.source, e.target, e.sourceOwner, e.targetOwner].includes(s.view.walletAddress))
      )
        continue;
      // The USD minimum scopes the wallet overview. An explicitly selected path can include
      // a transfer without a historical quote, including its final payout.
      if (!wanted.size && s.view.walletAddress && s.view.minimumUsd) {
        const value = usdValue(s, e);
        if (value === null ? !s.view.showUnpriced : value < s.view.minimumUsd) continue;
      }
      if (!pins.has(e.id) && !screenEvents([e], s.view).visible.length) continue;
      matched.set(e.id, e);
      if (!wanted.size && matched.size === 12) break;
    }
    if (wanted.size ? matched.size === wanted.size : matched.size === 12) break;
  }
  const events = wanted.size ? ids.flatMap((id) => matched.get(id) ?? []) : [...matched.values()];
  const byAddress = new Map<string, Label>();
  for (const label of s.labels)
    if (!byAddress.has(label.address)) byAddress.set(label.address, label);
  return {
    id: s.id,
    revision: s.revision,
    title: s.title,
    total,
    coverage: {
      complete: s.coverage.filter((window) => window.status === 'complete').length,
      partial: s.coverage.filter((window) => window.status === 'partial').length,
    },
    scope,
    scopeCount: count || events.length,
    movements: events.map((e) => {
      const source = e.sourceOwner ?? e.source,
        target = e.targetOwner ?? e.target;
      return {
        id: e.id,
        signature: e.signature,
        source,
        target,
        sourceLabel: byAddress.get(source)?.label,
        targetLabel: byAddress.get(target)?.label,
        amount: e.amount,
        decimals: e.asset.decimals,
        symbol: e.asset.symbol,
        kind: e.kind,
        time: e.time,
        mint: e.asset.mint,
      };
    }),
  };
}

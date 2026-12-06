import type { Event, ViewSettings } from '../../../packages/core/types';

export type HiddenItem = { kind: 'account' | 'transaction'; id: string };

export function endpoints(e: Event) {
  return [e.source, e.target, e.sourceOwner, e.targetOwner];
}

export function hiddenByAccount(e: Event, hidden: Set<string>): boolean {
  return !!hidden.size && endpoints(e).some((id) => !!id && hidden.has(id));
}

// Apply explicit hides last, including to pinned routes and SPL owner aliases.
export function allowedOnMap(view: ViewSettings) {
  const accounts = new Set(view.hidden);
  const transactions = new Set(view.hiddenTransactions);
  return (e: Event) => !transactions.has(e.signature) && !hiddenByAccount(e, accounts);
}

export function restorePatch(view: ViewSettings, item?: HiddenItem) {
  if (!item) return { hidden: [], hiddenTransactions: [] };
  return item.kind === 'account'
    ? { hidden: view.hidden.filter((id) => id !== item.id) }
    : { hiddenTransactions: (view.hiddenTransactions ?? []).filter((id) => id !== item.id) };
}

export function revealPatch(view: ViewSettings, events: Event[]) {
  const accounts = new Set(events.flatMap(endpoints));
  const signatures = new Set(events.map((e) => e.signature));
  return {
    hidden: view.hidden.filter((id) => !accounts.has(id)),
    hiddenTransactions: (view.hiddenTransactions ?? []).filter((id) => !signatures.has(id)),
  };
}

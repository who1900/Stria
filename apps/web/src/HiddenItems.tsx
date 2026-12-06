import { useState } from 'react';
import { accountLabel } from '../../../packages/core/entities';
import { short, type Snapshot } from '../../../packages/core/types';
import { movementAmount } from './route-summary';
import type { HiddenItem } from './map-visibility';
import './hidden-items.css';

export function HiddenItems({
  snapshot: s,
  restore,
}: {
  snapshot: Snapshot;
  restore?: (item?: HiddenItem) => void;
}) {
  const [query, search] = useState('');
  const [limit, show] = useState(40);
  const txs = new Map(s.transactions.map((tx) => [tx.signature, tx]));
  const items: HiddenItem[] = [
    ...s.view.hidden.map((id) => ({ kind: 'account' as const, id })),
    ...(s.view.hiddenTransactions ?? []).map((id) => ({ kind: 'transaction' as const, id })),
  ];
  const matches = items.filter(({ id }) => id.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="hidden-items">
      <p className="muted">
        Hidden items stay in the evidence and calculations. Extending the map keeps them hidden.
        {restore
          ? ' Restore one to locate it. Restore all keeps your filters and layout.'
          : ' This shared map is read-only.'}
      </p>
      {restore && (
        <button className="secondary" onClick={() => restore()}>
          Restore all
        </button>
      )}
      {items.length > 8 && (
        <input
          type="search"
          aria-label="Search hidden addresses or signatures"
          placeholder="Address or transaction signature"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(40);
          }}
        />
      )}
      {!matches.length && <p>No matching hidden items.</p>}
      {matches.slice(0, limit).map((item) => {
        const { id, kind } = item;
        const movement = txs.get(id)?.events.find((e) => e.kind === 'transfer');
        const detail =
          kind === 'account' ? accountLabel(s, id)?.label : movement && movementAmount(movement);
        return (
          <div className="hidden-item" key={id}>
            <div>
              <strong>
                {kind === 'account' ? 'Account' : 'Transaction'}
                {detail && ' · ' + detail}
              </strong>
              <code title={id}>{short(id, 10)}</code>
            </div>
            {restore && (
              <button className="secondary" onClick={() => restore(item)}>
                Restore
              </button>
            )}
          </div>
        );
      })}
      {matches.length > limit && <button onClick={() => show(limit + 40)}>Show more</button>}
    </div>
  );
}

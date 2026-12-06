import { ReverseTrace, type ReverseControls } from './ReverseTrace';
import { useMemo, useState } from 'react';
import { formatAmount, short, type Event, type Snapshot } from '../../../packages/core/types';
import {
  debitMint,
  newestCredits,
  openingBalance,
  priorCredits,
  type SourcePage,
} from '../../../packages/core/asset-sources';
import { post } from './api';
import './asset-sources.css';

// Keep search cursors while moving between transfers. Only receipts explicitly
// added by the investigator become part of the saved case or its shared evidence.
type Search = { page?: SourcePage; pending?: boolean; error?: string };
export function useSourceSearch() {
  const [searches, setSearches] = useState(new Map<string, Search>());
  return (s: Snapshot, event: Event) => {
    const key = JSON.stringify([s.id, event.id, event.source, debitMint(event)]);
    const state = searches.get(key);
    function update(next: Search) {
      setSearches((old) => {
        const copy = new Map(old);
        copy.delete(key);
        copy.set(key, next);
        if (copy.size > 32) copy.delete(copy.keys().next().value!);
        return copy;
      });
    }
    return {
      ...state,
      async load() {
        const last = state?.page;
        update({ page: last, pending: true });
        try {
          const page = await post<SourcePage>('/traces/' + s.id + '/asset-sources', {
            revision: s.revision,
            eventId: event.id,
            cursor: last?.cursor,
          });
          update({
            page: {
              ...page,
              scanned: (last?.scanned ?? 0) + page.scanned,
              unordered: (last?.unordered ?? 0) + page.unordered,
              credits: [...(last?.credits ?? []), ...page.credits],
            },
          });
        } catch (error) {
          update({ page: last, error: (error as Error).message });
        }
      },
    };
  };
}

export function AssetSources({
  s,
  event,
  search,
  reverse,
  reveal,
  add,
  disabled,
}: {
  s: Snapshot;
  event: Event;
  reverse?: ReverseControls;
  search: ReturnType<typeof useSourceSearch>;
  reveal: (event: Event, relatedIds: string[]) => void;
  add?: (anchor: Event, credit: Event) => void;
  disabled: boolean;
}) {
  const state = search(s, event);
  const [open, setOpen] = useState(s.view.reverseTrace?.start === event.id);
  const [limit, setLimit] = useState(5);
  const [query, setQuery] = useState('');
  const [largest, setLargest] = useState(false);
  const data = useMemo(() => {
    if (!open) return null;
    const tx = s.transactions.find((t) => t.signature === event.signature);
    if (!tx || tx.failed) return null;
    const loaded = priorCredits(event, s.transactions);
    const existing = new Set(loaded.credits.map((e) => e.id));
    const all = new Map([...(state.page?.credits ?? []), ...loaded.credits].map((e) => [e.id, e]));
    return {
      existing,
      count: all.size,
      credits: [...all.values()],
      balance: openingBalance(tx, event),
      unordered: loaded.unordered + (state.page?.unordered ?? 0),
    };
  }, [s.transactions, event, state.page, open]);
  const results = useMemo(() => {
    const term = query.trim().replaceAll(',', '');
    const credits = (data?.credits ?? []).filter(
      (e) =>
        !term ||
        [e.source, e.sourceOwner, e.signature].some((id) => id?.includes(term)) ||
        formatAmount(e.amount, event.asset.decimals, event.asset.decimals)
          .replaceAll(',', '')
          .includes(term),
    );
    credits.sort((a, b) => {
      if (!largest || a.amount === b.amount) return newestCredits(a, b);
      return BigInt(a.amount) > BigInt(b.amount) ? -1 : 1;
    });
    return credits;
  }, [data, event.asset.decimals, largest, query]);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(event.source)) return null;
  const mint = debitMint(event);
  const symbol = mint === 'SOL' ? 'SOL' : event.asset.symbol || short(mint);
  const amount = (value: string) =>
    formatAmount(value, event.asset.decimals, event.asset.decimals) + ' ' + symbol;
  return (
    <details open={open} className="asset-sources" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Trace {symbol} back</summary>
      {data && (
        <div className="source-body">
          <ReverseTrace s={s} event={event} controls={reverse} reveal={reveal} />
          <div>
            Debited account{' '}
            <a
              href={'https://solscan.io/account/' + event.source}
              target="_blank"
              rel="noreferrer"
              title={event.source}
            >
              {short(event.source, 7)} ↗
            </a>
            {mint !== 'SOL' && (
              <>
                {' '}
                ·{' '}
                <a
                  href={'https://solscan.io/token/' + mint}
                  target="_blank"
                  rel="noreferrer"
                  title={mint}
                >
                  Mint {short(mint)} ↗
                </a>
              </>
            )}
          </div>
          <div>
            Before this transaction
            <br />
            <strong>{data.balance == null ? 'Unknown' : amount(data.balance)}</strong>
          </div>
          <small>
            These earlier credits match the account and asset. Funds may have mixed or already been
            spent. Only transactions you add are saved. The tracing origin stays the same.
          </small>
          {add && (!state.page || state.page.cursor) && (
            <button
              className="secondary full"
              disabled={disabled || state.pending}
              onClick={state.load}
            >
              {state.pending
                ? 'Checking earlier transactions…'
                : state.page
                  ? 'Search further back'
                  : 'Search earlier transactions'}
            </button>
          )}
          {state.error && (
            <div className="notice" role="alert">
              {state.error}
            </div>
          )}
          <small role="status">
            {state.page
              ? (state.page.provider === 'helius' ? 'Helius' : 'Solana RPC') +
                ' · ' +
                state.page.scanned +
                ' transactions checked. ' +
                (state.page.cursor
                  ? 'Older history remains.'
                  : 'Last available page. Decoding or history may have gaps.')
              : 'Loaded evidence only.'}{' '}
            {data.count} earlier {data.count === 1 ? 'credit' : 'credits'} found.
            {data.unordered > 0 && ' Same-slot credits with unknown order were excluded.'}
          </small>
          {data.count > 5 && (
            <>
              <input
                type="search"
                aria-label="Filter earlier credits"
                placeholder="Address, signature or amount"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(5);
                }}
              />
              <select
                aria-label="Sort earlier credits"
                value={largest ? 'amount' : 'time'}
                onChange={(e) => {
                  setLargest(e.target.value === 'amount');
                  setLimit(5);
                }}
              >
                <option value="time">Newest first</option>
                <option value="amount">Largest first</option>
              </select>
              {query.trim() && (
                <small role="status">
                  {results.length} matching {results.length === 1 ? 'credit' : 'credits'}
                </small>
              )}
            </>
          )}
          {results.slice(0, limit).map((e) => {
            const saved = data.existing.has(e.id);
            const sender = e.sourceOwner ?? e.source;
            return (
              <div className="source-credit" key={e.id}>
                <strong>{amount(e.amount)}</strong>
                <span title={sender}>
                  {e.kind === 'mint'
                    ? 'Token issuance'
                    : e.kind === 'wrap'
                      ? 'Wrapped SOL'
                      : (e.kind === 'unwrap' ? 'Unwrapped from ' : 'From ') + short(sender, 7)}
                </span>
                <small>
                  {e.signature === event.signature
                    ? 'Earlier in this transaction'
                    : e.time == null
                      ? 'Slot ' + e.slot
                      : new Date(e.time * 1000).toISOString().slice(0, 19).replace('T', ' ') +
                        ' UTC'}
                  {' · '}
                  <a
                    href={'https://solscan.io/tx/' + e.signature}
                    target="_blank"
                    rel="noreferrer"
                    title={e.signature}
                  >
                    {short(e.signature)} ↗
                  </a>
                </small>
                <button
                  className="secondary"
                  disabled={disabled || (!saved && !add)}
                  onClick={() => (saved ? reveal(e, [event.id]) : add?.(event, e))}
                >
                  {saved ? 'Show on map' : 'Add to map'}
                </button>
              </div>
            );
          })}
          {results.length > limit && (
            <button className="secondary" onClick={() => setLimit((n) => n + 10)}>
              Show more credits
            </button>
          )}
        </div>
      )}
    </details>
  );
}

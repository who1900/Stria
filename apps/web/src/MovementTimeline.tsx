import { TokenIcon } from './TokenIcon';
import { useMemo, useState } from 'react';
import { formatAmount, short, type Event } from '../../../packages/core/types';
import { endpoints } from './map-visibility';
import './movement-timeline.css';

export function MovementTimeline({
  loaded,
  mapped,
  selection,
  reveal,
  readonly,
}: {
  loaded: Event[];
  mapped: Set<string>;
  selection: string;
  reveal: (event: Event) => void;
  readonly: boolean;
}) {
  const [scope, setScope] = useState('selection');
  const [newest, setNewest] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const rows = useMemo(() => {
    const needle = query.trim().replaceAll(',', '').toLowerCase();
    const selected = loaded.find((e) => e.id === selection);
    const items = loaded.filter((e) => {
      if (scope === 'map' && !mapped.has(e.id)) return false;
      if (
        scope === 'selection' &&
        e.signature !== (selected?.signature ?? selection) &&
        e.actionId !== selection &&
        !endpoints(e).includes(selection)
      )
        return false;
      return (
        !needle ||
        [
          ...endpoints(e),
          e.signature,
          e.asset.mint,
          e.asset.symbol,
          formatAmount(e.amount, e.asset.decimals, e.asset.decimals).replaceAll(',', ''),
        ].some((v) => v?.toLowerCase().includes(needle))
      );
    });
    return newest ? items.reverse() : items;
  }, [loaded, mapped, selection, scope, newest, query]);
  const count = rows.reduce((n, e) => n + Number(mapped.has(e.id)), 0);
  return (
    <>
      <div className="timeline-tools">
        <select
          aria-label="Timeline scope"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
            setLimit(50);
          }}
        >
          <option value="selection">Selection</option>
          <option value="map">On map</option>
          <option value="all">All loaded</option>
        </select>
        <button onClick={() => setNewest(!newest)}>
          {newest ? 'Newest first ↓' : 'Oldest first ↑'}
        </button>
      </div>
      <input
        type="search"
        aria-label="Filter timeline"
        placeholder="Address, signature, token or amount"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(50);
        }}
      />
      <p className="muted">
        {count} on map · {rows.length - count} outside map
      </p>
      {count < rows.length && (
        <p className="fine-print">
          {readonly
            ? 'Changes here only affect this preview.'
            : 'Adding a transfer reveals its accounts and keeps the rest of your map.'}
        </p>
      )}
      {rows.slice(0, limit).map((event) => (
        <button
          key={event.id}
          className={'timeline-event' + (selection === event.id ? ' current' : '')}
          onClick={() => reveal(event)}
        >
          <span className="timeline-dot" />
          <div>
            <b>
              <TokenIcon event={event} time={event.time} asset={event.asset} />
              {formatAmount(event.amount, event.asset.decimals, event.asset.decimals)}{' '}
              {event.asset.symbol}
            </b>
            <span>
              {short(event.sourceOwner ?? event.source)} →{' '}
              {short(event.targetOwner ?? event.target)}
            </span>
            <small>
              {event.time
                ? new Date(event.time * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
                : 'Slot ' + event.slot}
            </small>
            <strong>
              {mapped.has(event.id) ? 'Show on map' : readonly ? 'Show in preview' : 'Add to map'} →
            </strong>
          </div>
        </button>
      ))}
      {rows.length > limit && (
        <button className="secondary full" onClick={() => setLimit(limit + 50)}>
          Show more ({rows.length - limit})
        </button>
      )}
    </>
  );
}

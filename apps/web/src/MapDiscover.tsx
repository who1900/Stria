import { useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, Crosshair } from 'lucide-react';
import { accountLabel } from '../../../packages/core/entities';
import { sender, recipient } from '../../../packages/core/flow-analysis';
import { mapSignals, type MapSignalKind } from '../../../packages/core/map-signals';
import {
  mapSignificance,
  rankTransfers,
  type RankedTransfer,
} from '../../../packages/core/map-significance';
import { formatAmount, short, type Event, type Snapshot } from '../../../packages/core/types';
import { MapGlyph } from './MapGlyph';
import './map-discover.css';

const categories = {
  outgoing: 'Outgoing transfers',
  large: 'Large transfers on the map',
  recipients: 'Top recipients',
  returns: 'Return transfers',
  exchange: 'Exchanges',
  bridge: 'Bridges',
  swap: 'Swaps',
  collateral: 'Collateral',
  lending: 'Lending',
  multisig: 'Multisigs',
  staking: 'Staking',
  service: 'Other services',
  risk: 'Flagged addresses',
  noted: 'Annotated movements',
} satisfies Record<
  MapSignalKind | 'outgoing' | 'large' | 'recipients' | 'returns' | 'noted',
  string
>;
type Category = keyof typeof categories;
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});
const quantity = (e: Event) =>
  formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
const stamp = (e: Event) =>
  e.time === null
    ? 'Slot ' + e.slot
    : new Date(e.time * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
type RecipientGroup = {
  address: string;
  asset?: Event['asset'];
  amount: bigint;
  dollars: number;
  rows: RankedTransfer[];
};
function recipientGroups(ranked: RankedTransfer[]) {
  const byKey = new Map<string, RecipientGroup>();
  for (const row of ranked) {
    const address = recipient(row.event),
      asset = row.basis === 'asset' ? row.event.asset : undefined;
    const key = JSON.stringify([address, asset?.id]);
    const group = byKey.get(key) ?? { address, asset, amount: 0n, dollars: 0, rows: [] };
    if (asset) group.amount += BigInt(row.event.amount);
    group.dollars += row.usd ?? 0;
    group.rows.push(row);
    byKey.set(key, group);
  }
  return [...byKey.values()].sort((a, b) => {
    if (!a.asset && !b.asset) return b.dollars - a.dollars;
    if (!a.asset || !b.asset) return a.asset ? 1 : -1;
    return (
      a.asset.id.localeCompare(b.asset.id) ||
      (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1)
    );
  });
}

export function useVisibleSignalGroups(s: Snapshot, events: Event[]) {
  return useMemo(() => {
    const grouped = new Map<MapSignalKind, Event[]>();
    const signals = mapSignals(s);
    for (const e of mapSignificance(s,events).visible) {
      for (const kind of new Set(signals.get(e.id)?.map((signal) => signal.kind))) {
        const list = grouped.get(kind) ?? [];
        list.push(e);
        grouped.set(kind, list);
      }
    }
    return grouped;
  }, [s,events]);
}

export function MapDiscover({
  snapshot: s,
  events,
  onChoose,
  onToggleContext,
  initialCategory,
}: {
  snapshot: Snapshot;
  events: Event[];
  onChoose: (eventId: string) => void;
  onToggleContext?: () => void;
  initialCategory?: MapSignalKind;
}) {
  const { anchor, visible, moves, noted, returns, large } = useMemo(
    () => mapSignificance(s, events),
    [s, events],
  );
  const signals = useMemo(() => mapSignals(s), [s]);
  const outgoing = useMemo(
    () =>
      rankTransfers(
        s,
        anchor ? moves.filter((e) => sender(e) === anchor || e.source === anchor) : moves,
      ),
    [s, moves, anchor],
  );
  const recipients = useMemo(() => recipientGroups(outgoing), [outgoing]);
  const groups = useVisibleSignalGroups(s,events);
  const [category, choose] = useState<Category>(initialCategory ?? 'outgoing'),
    [limit, more] = useState(8);
  const [openRecipient, open] = useState(''),
    [memberLimit, showMembers] = useState(5);
  const [windowLimit, moreWindows] = useState(4);
  const name = (address: string) => accountLabel(s, address)?.label || short(address);
  const count = (kind: Category) => {
    if (kind === 'outgoing') return outgoing.length;
    if (kind === 'recipients') return recipients.length;
    if (kind === 'returns') return returns.size;
    if (kind === 'large') return large.size;
    if (kind === 'noted') return noted.size;
    return groups.get(kind)?.length ?? 0;
  };
  const source = (value: string) =>
    /^https?:\/\//i.test(value) ? (
      <a href={value} target="_blank" rel="noreferrer">
        Source <ArrowUpRight size={12} />
      </a>
    ) : (
      value
    );
  const movement = (e: Event, detail?: React.ReactNode) => (
    <li className="discover-movement" key={e.id}>
      <button
        type="button"
        className="discover-select"
        onClick={() => onChoose(e.id)}
        title="Show this movement on the map"
      >
        <span className="discover-parties" title={sender(e) + ' → ' + recipient(e)}>
          {name(sender(e))} → {name(recipient(e))}
        </span>
        <strong>{quantity(e)}</strong>
        <Crosshair size={15} aria-hidden="true" />
      </button>
      {detail && <div className="discover-reason">{detail}</div>}
      <small>
        {stamp(e)} ·{' '}
        <a
          href={'https://solscan.io/tx/' + encodeURIComponent(e.signature)}
          target="_blank"
          rel="noreferrer"
          title={e.signature}
        >
          Transaction <ArrowUpRight size={11} />
        </a>
      </small>
    </li>
  );
  const compareNote = outgoing.every((row) => row.basis === 'asset')
    ? 'Ranked within each asset by token amount.'
    : 'Ranked by historical USD value. Unpriced amounts are ranked separately within each asset.';
  const direct = category === 'outgoing' || category === 'recipients';
  const incomplete = s.coverage.filter((c) => c.status === 'partial');
  const partial = incomplete.length;
  const hasFocus = !!(s.view.focusEvents?.length || s.view.connectionPath?.length);
  const contextOpen = hasFocus ? s.view.showFocusContext : s.view.showContext;
  const categoryName = (k: Category) =>
    k === 'outgoing' && !anchor ? 'Largest transfers' : categories[k];
  const flags =
    category === 'large'
      ? large
      : category === 'returns'
        ? returns
        : category === 'noted'
          ? noted
          : undefined;
  const selectCategory = (key: Category) => {
    choose(key);
    more(8);
    open('');
    showMembers(5);
  };
  return (
    <section className="map-discover">
      <label className="discover-view">
        Find on the map
        <select value={category} onChange={(e) => selectCategory(e.target.value as Category)}>
          {(Object.keys(categories) as Category[]).map((k) => (
            <option key={k} value={k}>
              {categoryName(k)} · {count(k)}
            </option>
          ))}
        </select>
      </label>
      <div className="discover-shortcuts" aria-label="Signals found on this map">
        {(
          [
            'risk',
            'bridge',
            'exchange',
            'collateral',
            'multisig',
            'returns',
            'swap',
            'large',
          ] as const
        )
          .filter((key) => count(key) > 0)
          .slice(0, 3)
          .map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={category === key}
              onClick={() => selectCategory(key)}
            >
              <span style={{ color: 'var(--map-' + (key === 'returns' ? 'return' : key) + ')' }}>
                <MapGlyph kind={key === 'returns' ? 'return' : key} />
              </span>
              {key === 'large' ? 'Large' : key === 'returns' ? 'Returns' : categories[key]} ·{' '}
              {count(key)}
            </button>
          ))}
      </div>
      <p className="discover-scope">
        {direct && anchor && (
          <>
            Sent by <strong title={anchor}>{name(anchor)}</strong>.{' '}
          </>
        )}
        {visible.length.toLocaleString()} {visible.length === 1 ? 'movement' : 'movements'} on this
        map · {s.transactions.length.toLocaleString()} loaded transactions.{' '}
        {partial
          ? partial + ' partial history ' + (partial === 1 ? 'window.' : 'windows.')
          : s.coverage.length
            ? 'Coverage applies to the checked intervals.'
            : 'History coverage unverified.'}
      </p>
      {onToggleContext && (
        <button
          type="button"
          className="discover-context link"
          aria-pressed={!!contextOpen}
          onClick={() => {
            onToggleContext();
            more(8);
            open('');
          }}
        >
          {contextOpen ? 'Return to saved focus' : 'Show also loaded context'}
        </button>
      )}
      {partial > 0 && (
        <details className="discover-coverage">
          <summary>Incomplete history · {partial}</summary>
          <ul>
            {incomplete.slice(0, windowLimit).map((c, i) => (
              <li key={c.address + ':' + c.fromSlot + ':' + i}>
                <b title={c.address}>{name(c.address)}</b> · Slots {c.fromSlot.toLocaleString()}–
                {c.toSlot.toLocaleString()}
                <span>{c.reason || 'The provider has not verified this interval.'}</span>
              </li>
            ))}
          </ul>
          {partial > windowLimit && (
            <button type="button" className="link" onClick={() => moreWindows((n) => n + 8)}>
              More intervals
            </button>
          )}
        </details>
      )}
      {direct && outgoing.length > 0 && <p className="discover-condition">{compareNote}</p>}
      {category === 'returns' && (
        <p className="discover-condition">
          {anchor
            ? 'A later transfer back to ' +
              name(anchor) +
              ' through a time-ordered route in the same asset. Attribution requires the flow models.'
            : 'Select an investigation wallet or source transfer to identify a return destination.'}
        </p>
      )}
      {!count(category) ? (
        <p className="discover-empty">No matching movements in the current map view.</p>
      ) : (
        <ul className="discover-results">
          {category === 'outgoing'
            ? outgoing
                .slice(0, limit)
                .map(({ event, usd: value, basis }) =>
                  movement(
                    event,
                    value === null
                      ? 'Unpriced · ' + event.asset.symbol
                      : usd.format(value) +
                          ' at observation' +
                          (basis === 'asset' ? ' · ranked by token amount' : ''),
                  ),
                )
            : category === 'recipients'
              ? recipients.slice(0, limit).map((g) => {
                  const key = JSON.stringify([g.address, g.asset?.id]),
                    expanded = openRecipient === key;
                  return (
                    <li key={key} className="discover-recipient">
                      <button
                        className="discover-select"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => {
                          open(expanded ? '' : key);
                          showMembers(5);
                        }}
                      >
                        <span title={g.address}>{name(g.address)}</span>
                        <strong title={g.asset?.mint}>
                          {g.asset
                            ? formatAmount(String(g.amount), g.asset.decimals, g.asset.decimals) +
                              ' ' +
                              g.asset.symbol
                            : usd.format(g.dollars)}
                        </strong>
                        <ChevronDown size={15} />
                      </button>
                      <small>
                        {g.rows.length} {g.rows.length === 1 ? 'transfer' : 'transfers'} ·{' '}
                        {g.asset ? 'Within ' + g.asset.symbol : 'Historically priced subtotal'}
                      </small>
                      {expanded && (
                        <>
                          <ul>
                            {g.rows.slice(0, memberLimit).map(({ event }) => movement(event))}
                          </ul>
                          {memberLimit < g.rows.length && (
                            <button className="link" onClick={() => showMembers((n) => n + 10)}>
                              More transfers
                            </button>
                          )}
                        </>
                      )}
                    </li>
                  );
                })
              : flags
                ? events
                    .filter((e) => flags.has(e.id))
                    .slice(0, limit)
                    .map((e) => movement(e, flags.get(e.id)))
                : groups
                    .get(category as MapSignalKind)
                    ?.slice(0, limit)
                    .map((e) =>
                      movement(
                        e,
                        signals
                          .get(e.id)
                          ?.filter((x) => x.kind === category)
                          .map((x, i) => (
                            <div key={i}>
                              <b
                                className="discover-signal"
                                style={{ color: 'var(--map-' + x.kind + ')' }}
                              >
                                <MapGlyph kind={x.kind} /> {x.label}
                              </b>{' '}
                              · {x.detail}
                              {x.source && <> · {source(x.source)}</>}
                            </div>
                          )),
                      ),
                    )}
        </ul>
      )}
      {count(category) > limit && (
        <button type="button" className="discover-more" onClick={() => more((n) => n + 12)}>
          Show more · {count(category) - limit} remaining
        </button>
      )}
    </section>
  );
}

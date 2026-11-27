import { Fragment } from 'react';
import { Compass } from 'lucide-react';
import type { MapSignal, MapSignalKind } from '../../../packages/core/map-signals';
import type { Event, Snapshot } from '../../../packages/core/types';
import { MapGlyph } from './MapGlyph';
import { useVisibleSignalGroups } from './MapDiscover';
import './map-signal-key.css';

const operationNames: Record<MapSignalKind, string> = {
  exchange: 'Exchange wallet',
  swap: 'Swap',
  bridge: 'Bridge',
  collateral: 'Collateral deposited or released',
  lending: 'Lending or repayment',
  multisig: 'Multisig',
  staking: 'Staking',
  service: 'Known service',
  risk: 'Reported or confirmed incident',
};

const shortNames = {
  risk: 'Flagged',
  bridge: 'Bridge',
  exchange: 'Exchange',
  collateral: 'Collateral',
  multisig: 'Multisig',
  swap: 'Swap',
  lending: 'Loan',
  staking: 'Stake',
  service: 'Service',
} satisfies Record<MapSignalKind, string>;

export function MapHighlightCommands({
  snapshot,
  events,
  open,
}: {
  snapshot: Snapshot;
  events: Event[];
  open: (kind?: MapSignalKind) => void;
}) {
  const groups = useVisibleSignalGroups(snapshot, events);
  return (
    <div className="map-highlight-commands">
      <button className="map-highlights-trigger" onClick={() => open()}>
        <Compass size={16} aria-hidden="true" /> Highlights
      </button>
      {(Object.keys(shortNames) as MapSignalKind[])
        .filter((kind) => groups.has(kind))
        .slice(0, 2)
        .map((kind) => {
          const total = groups.get(kind)!.length;
          return (
            <button
              key={kind}
              className="map-category-shortcut"
              onClick={() => open(kind)}
              title={operationNames[kind] + ' · ' + total}
              aria-label={'Show on map: ' + shortNames[kind] + ' (' + total + ')'}
              style={{ color: 'var(--map-' + kind + ')' }}
            >
              <MapGlyph kind={kind} size={15} />
              <span>{shortNames[kind]}</span>
              {total.toLocaleString()}
            </button>
          );
        })}
    </div>
  );
}

export function MapSignalKey() {
  return (
    <>
      <h3>Operations on the map</h3>
      <dl>
        {(Object.keys(operationNames) as MapSignalKind[]).map((kind) => (
          <Fragment key={kind}>
            <dt style={{ color: 'var(--map-' + kind + ')' }}>
              <MapGlyph kind={kind} size={17} />
            </dt>
            <dd>{operationNames[kind]}</dd>
          </Fragment>
        ))}
      </dl>
      <h3>Highlights</h3>
      <dl>
        <dt style={{ color: 'var(--map-large)' }}>
          <MapGlyph kind="large" size={17} />
        </dt>
        <dd>
          Large transfer within the visible evidence. Open Highlights to see the basis for
          comparison.
        </dd>
        <dt style={{ color: 'var(--map-return)' }}>
          <MapGlyph kind="return" size={17} />
        </dt>
        <dd>
          A later transfer brought the same asset back to the investigation wallet, directly or
          through intermediaries. Open its path to check attribution.
        </dd>
        <dt style={{ color: 'var(--map-noted)' }}>
          <MapGlyph kind="noted" size={17} />
        </dt>
        <dd>Movement with an investigation note.</dd>
        <dt>
          <MapGlyph kind="repeat" size={17} />
        </dt>
        <dd>Repeated matching movements. Select the route to inspect individual transactions.</dd>
      </dl>
    </>
  );
}

export function MovementEvidence({ signals }: { signals?: readonly MapSignal[] }) {
  if (!signals?.length) return null;
  return (
    <section className="movement-evidence" aria-label="Operation evidence">
      {signals.map((signal, index) => (
        <div className="movement-evidence-item" key={index}>
          <strong style={{ color: 'var(--map-' + signal.kind + ')' }}>
            <MapGlyph kind={signal.kind} size={16} />
            {signal.label}
          </strong>
          <p>{signal.detail}</p>
          {/^https?:\/\//i.test(signal.source) ? (
            <a href={signal.source} target="_blank" rel="noreferrer">
              View source ↗
            </a>
          ) : (
            <small>{signal.source}</small>
          )}
        </div>
      ))}
    </section>
  );
}

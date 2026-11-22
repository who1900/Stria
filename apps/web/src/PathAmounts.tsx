import { useMemo } from 'react';
import {
  pathAttribution,
  resolveConnectionPath,
  sourceAttribution,
} from '../../../packages/core/path-attribution';
import {
  formatAmount,
  short,
  type Allocation,
  type Event,
  type Snapshot,
} from '../../../packages/core/types';
import './path-amounts.css';

function evidenceAmount(event: Event, value: Allocation | undefined) {
  return value
    ? formatAmount(value.amount, event.asset.decimals, event.asset.decimals) +
        ' ' +
        event.asset.symbol
    : 'Unknown';
}

export function CurrentPathLine({
  s,
  event,
  path,
}: {
  s: Snapshot;
  event: Event;
  path: readonly Event[];
}) {
  if (!path.some((e) => e.id === event.id)) return null;
  const branch = pathAttribution(s, path, event).find((v) => v.model === s.model)?.allocation;
  const total = sourceAttribution(s, path, event).find((v) => v.model === s.model)?.allocation;
  const amount = (a: Allocation | undefined) =>
    evidenceAmount(event, a) + (a?.status === 'uncertain' ? ' (uncertain)' : '');
  return (
    <span className="path-current-line">
      {s.model} · This path {amount(branch)} · All paths {amount(total)}
    </span>
  );
}

export function PathAmounts({
  s,
  event,
  path,
  observed = false,
  compact = false,
}: {
  s: Snapshot;
  event: Event;
  path?: readonly Event[];
  observed?: boolean;
  compact?: boolean;
}) {
  const saved = useMemo(
    () =>
      !path && s.view.connectionPath?.length
        ? resolveConnectionPath(s, s.view.connectionPath)
        : undefined,
    [s, path],
  );
  const movements = path ?? saved;
  if (!movements?.length || !movements.some((e) => e.id === event.id)) return null;
  const source = movements[0];
  const branch = pathAttribution(s, movements, event);
  const total = sourceAttribution(s, movements, event);
  const reasons = [
    ...new Set(
      [...branch, ...total].flatMap(({ allocation }) =>
        allocation?.status === 'uncertain' ? [allocation.reason || 'Incomplete evidence'] : [],
      ),
    ),
  ];
  const cell = (a: Allocation | undefined) => (
    <td title={a?.reason}>
      {evidenceAmount(event, a)}
      {a?.status === 'uncertain' && <small>Uncertain</small>}
    </td>
  );
  return (
    <section
      className={'path-amounts' + (compact ? ' compact-amounts' : '')}
      aria-label="Path and all-path estimates"
    >
      {observed && (
        <p>
          Observed {event.kind}{' '}
          <strong>
            {formatAmount(event.amount, event.asset.decimals, event.asset.decimals)}{' '}
            {event.asset.symbol}
          </strong>
        </p>
      )}
      <p>
        From{' '}
        <a
          href={'https://solscan.io/tx/' + source.signature}
          target="_blank"
          rel="noreferrer"
          title={source.signature}
        >
          {formatAmount(source.amount, source.asset.decimals, source.asset.decimals)}{' '}
          {source.asset.symbol} · {short(source.signature)}
        </a>
      </p>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>This path</th>
            <th>All paths</th>
          </tr>
        </thead>
        <tbody>
          {branch.map(({ model, allocation }, i) => (
            <tr key={model}>
              <th scope="row">{model === 'HAIRCUT' ? 'Haircut' : model}</th>
              {cell(allocation)}
              {cell(total[i]?.allocation)}
            </tr>
          ))}
        </tbody>
      </table>
      {!compact && (
        <small>
          Both columns start from the transfer above. “All paths” also includes other recorded
          routes from that source.
        </small>
      )}
      {reasons.map((r) => (
        <small key={r}>{r}</small>
      ))}
    </section>
  );
}

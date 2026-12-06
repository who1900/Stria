import { contributions } from '../../../packages/core/reverse-amounts';
import { useMemo, useState } from 'react';
import {
  defaultTraceDepth,
  maxTraceDepth,
  formatAmount,
  parseAmount,
  short,
  type Event,
  type Snapshot,
} from '../../../packages/core/types';
import type { ReverseOptions } from '../../../packages/core/reverse-trace';
export type ReverseControls = {
  check: () => void;
  checking: boolean;
  running: boolean;
  start: (options?: ReverseOptions, older?: number) => void;
  pause: () => void;
  disabled: boolean;
};
export function ReverseTrace({
  s,
  event,
  controls,
  reveal,
}: {
  s: Snapshot;
  event: Event;
  controls?: ReverseControls;
  reveal: (event: Event, relatedIds: string[]) => void;
}) {
  const amounts = useMemo(
    () => contributions(s),
    [s.transactions, s.view.reverseTrace, s.view.reverseLedgers],
  );
  const ledgers = s.view.reverseLedgers;
  const more = ledgers?.some((l) => !l.done && !l.error);
  const run = s.view.reverseTrace;
  const [depth, setDepth] = useState(run?.depth ?? defaultTraceDepth),
    [width, setWidth] = useState(run?.width ?? 2),
    [order, setOrder] = useState<ReverseOptions['order']>(run?.order ?? 'recent');
  const byId = useMemo(
    () => new Map(s.transactions.flatMap((t) => t.events.map((e) => [e.id, e] as const))),
    [s.transactions],
  );
  const [minimum, setMinimum] = useState(run?.minimum ?? '0');
  let valid = minimum.length <= 48;
  try {
    parseAmount(minimum || '0', event.asset.decimals);
  } catch {
    valid = false;
  }
  const selected = run?.start === event.id;
  return (
    <section className="reverse-trace">
      {controls && !controls.running && (
        <details open={selected ? undefined : true} key={String(selected)}>
          <summary>Auto-trace sources</summary>
          <div className="reverse-options">
            <label>
              Depth
              <select value={depth} onChange={(e) => setDepth(+e.target.value)}>
                {Array.from({ length: maxTraceDepth }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} {i ? 'hops' : 'hop'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sources per step
              <select value={width} onChange={(e) => setWidth(+e.target.value)}>
                {[1, 2, 3, 4, 8].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Minimum in starting asset ({event.asset.symbol})
            <input
              inputMode="decimal"
              placeholder="0"
              value={minimum}
              onChange={(e) => setMinimum(e.target.value.replace(',', '.'))}
              aria-invalid={!valid}
            />
          </label>
          {!valid && (
            <small>Enter a nonnegative amount with up to {event.asset.decimals} decimals.</small>
          )}
          <label>
            Prioritize receipts
            <select
              value={order}
              onChange={(e) => setOrder(e.target.value as ReverseOptions['order'])}
            >
              <option value="recent">Most recent first</option>
              <option value="largest">Largest amount first</option>
            </select>
          </label>
          <small>
            Searches loaded evidence and recent pages before each payment. Follows decoded swaps and
            SOL wrapping. Stops at unresolved swaps, known services and issuance. Earlier credits
            are possible sources. Mixing and intervening spending can change their contribution.
          </small>
          {run && (
            <small>
              A new search replaces the previous search progress. Added transfers stay on this map.
            </small>
          )}
          <button
            className="primary full"
            disabled={controls.disabled || !valid}
            onClick={() =>
              controls.start({ start: event.id, depth, width, order, minimum: minimum || '0' })
            }
          >
            Trace back {depth} {depth === 1 ? 'hop' : 'hops'}
          </button>
        </details>
      )}
      {run && (
        <>
          <strong>
            {controls?.running
              ? 'Tracing sources…'
              : run.pending.length
                ? 'Reverse trace paused'
                : 'Reverse trace results'}{' '}
            · {run.depth} hops
          </strong>
          <small>
            {run.scanned.toLocaleString()} history records scanned across branches ·{' '}
            {run.pending.length} branches pending. Minimum {run.minimum ?? 0} in the starting asset
            only (SOL and WSOL share the threshold). Wrapping and account closures are shown
            separately. Other payments may exist. Candidate links only. The tracing origin and
            history coverage are unchanged.
          </small>
          {selected && run.steps.some((x) => x.credits.length > 0) && (
            <>
              <strong>{amounts.get(run.start) ?? 'How much reached this payment?'}</strong>
              {controls && (!ledgers || more) && (
                <button
                  className="primary full"
                  disabled={controls.disabled || controls.running || controls.checking}
                  onClick={controls.check}
                >
                  {controls.checking
                    ? 'Checking history…'
                    : more
                      ? 'Continue checking history'
                      : 'Calculate LIFO, FIFO & Haircut'}
                </button>
              )}
              <small>
                Each estimate follows one receipt to the target. Do not add successive hops. Uses
                account history, decoded swaps and endpoint balances, rounded down at each spend.
                Other sources may exist.
              </small>
              {ledgers && (
                <small>
                  {ledgers.reduce((n, l) => n + l.changes.length, 0).toLocaleString()} movements
                  checked · {more ? 'Partial history · ' : ''}0* upper bound rounds to zero · ≤
                  upper bound with missing earlier history · ? unavailable
                </small>
              )}
            </>
          )}
          {controls?.running ? (
            <button className="secondary full" onClick={controls.pause}>
              Pause after this step
            </button>
          ) : (
            controls &&
            !!run.pending.length && (
              <button
                className="primary full"
                disabled={controls.disabled}
                onClick={() => controls.start()}
              >
                Continue reverse trace
              </button>
            )
          )}
          {run.steps.map((step, index) => {
            const parent = byId.get(step.id);
            return (
              <div className="reverse-step" key={step.id + ':' + index}>
                <b>
                  Hop {step.level} ·{' '}
                  {parent ? short(parent.sourceOwner ?? parent.source) : 'Unavailable'}
                </b>
                {step.credits.map((id) => {
                  const e = byId.get(id);
                  return (
                    e && (
                      <button
                        key={id}
                        className="link"
                        title={e.signature}
                        onClick={() => reveal(e, [step.id])}
                      >
                        {short(e.sourceOwner ?? e.source, 7)} ·{' '}
                        {formatAmount(e.amount, e.asset.decimals, e.asset.decimals)}{' '}
                        {e.asset.symbol} ↗{' '}
                        <small style={{ display: 'block' }}>{amounts.get(id)}</small>
                      </button>
                    )
                  );
                })}
                <small>{ledgers?.find((l) => l.id === step.id)?.error ?? step.reason}</small>
                {step.cursor && controls && (
                  <button
                    className="secondary"
                    disabled={controls.disabled || controls.running}
                    onClick={() => controls.start(undefined, index)}
                  >
                    Search older on this branch
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

import { useMemo, useState } from 'react';
import { api } from './api';
import { PathAmounts } from './PathAmounts';
import { resolveConnectionPath } from '../../../packages/core/path-attribution';
import type { StepPage } from '../../../packages/core/evidence-steps';
import { directIncident, modelAllocations } from '../../../packages/core/incidents';
import {
  formatAmount,
  ordered,
  short,
  type Snapshot,
  type Event,
  type Model,
  type Coverage,
  type HistoryInterval,
} from '../../../packages/core/types';

export interface HistoryControls {
  onVerify?: (event: Event, model: Model) => void;
  disabled?: boolean;
}
export function TransferResult({
  s,
  event,
  onVerify,
  disabled,
}: { s: Snapshot; event: Event } & HistoryControls) {
  const match = directIncident(event);
  const path = useMemo(
    () =>
      s.view.connectionPath?.length ? resolveConnectionPath(s, s.view.connectionPath) : undefined,
    [s],
  );
  const onPath = path?.some((e) => e.id === event.id);
  const sameSource = onPath && path?.[0]?.id === s.rootEventId && path[0].amount === s.rootAmount;
  const values = modelAllocations(s, event);
  const differs = new Set(values?.map((v) => v.allocation?.amount)).size > 1;
  const context = useMemo(() => {
    if (!values) return;
    const events = ordered(s.transactions).flatMap((tx) => tx.events);
    const start = events.findIndex((e) => e.id === s.rootEventId);
    if (start < 0) return;
    const origin = events[start];
    const receipt =
      differs &&
      events
        .slice(
          start + 1,
          events.findIndex((e) => e.id === event.id),
        )
        .reverse()
        .find(
          (e) =>
            e.kind === 'transfer' &&
            e.asset.id === event.asset.id &&
            e.target === event.source &&
            e.source !== e.target,
        );
    return { origin, receipt };
  }, [s, event.id, event.source, event.asset.id, differs, !!values]);
  if (!match && !values && !onPath) return null;
  const reasons = [...new Set(values?.map((v) => v.allocation?.reason).filter(Boolean))];
  const intervals = new Map<string, { model: Model; gap: HistoryInterval }>();
  for (const v of values ?? [])
    if (v.allocation?.historyGap) {
      const gap = v.allocation.historyGap;
      intervals.set([gap.address, gap.fromSlot, gap.toSlot].join('/'), { model: v.model, gap });
    }
  const checks = s.coverage
    .filter(
      (c) =>
        c.checkedForEvent === event.id &&
        c.comparison?.rootEventId === s.rootEventId &&
        c.comparison?.rootAmount === s.rootAmount,
    )
    .sort((a, b) => b.comparison!.lastRevision - a.comparison!.lastRevision);
  for (const c of checks)
    if (c.status === 'partial' && c.cursor)
      intervals.set([c.address, c.fromSlot, c.toSlot].join('/'), { model: s.model, gap: c });
  const checkpoint = (gap: Pick<Coverage, 'address' | 'fromSlot' | 'toSlot'>) =>
    s.coverage.find(
      (c) =>
        c.scope === 'slot-interval' &&
        c.address === gap.address &&
        c.fromSlot === gap.fromSlot &&
        c.toSlot === event.slot,
    );
  return (
    <section
      className={match ? 'transfer-result incident-transfer' : 'transfer-result'}
      aria-label={match ? 'Direct incident transfer' : 'Transfer attribution'}
    >
      {s.authorEvidence
        ?.flatMap((a) => a.coverage)
        .filter((c) => c.checkedForEvent === event.id)
        .map((c, i) => (
          <small key={i}>
            Author’s receipt · {short(c.address)} · slots {c.fromSlot}–{c.toSlot} · {c.status}.{' '}
            {checks.some(
              (v) =>
                v.status === 'complete' &&
                v.address === c.address &&
                v.fromSlot === c.fromSlot &&
                v.toSlot === c.toSlot,
            )
              ? 'Independently checked here.'
              : 'Independent check pending.'}
          </small>
        ))}
      {match && (
        <>
          <b>Direct transfer to incident address</b>
          <div>
            {match.record.name} · {match.record.date}
          </div>
          <div title={match.address}>
            {short(match.address)} ·{' '}
            <a href={match.record.source} target="_blank" rel="noreferrer">
              {match.record.publisher} address report ↗
            </a>
          </div>
        </>
      )}
      {onPath && <PathAmounts s={s} event={event} path={path} />}
      {values ? (
        <>
          {!sameSource && (
            <>
              <b>
                {onPath ? 'All paths from the separate investigation source · ' : 'Estimated from '}
                {context
                  ? `the selected ${context.origin.kind} (${formatAmount(s.rootAmount, context.origin.asset.decimals, context.origin.asset.decimals)} ${context.origin.asset.symbol})`
                  : 'the selected origin'}
              </b>
              <dl aria-label="Tracked amount on this transfer">
                {values.map(({ model, allocation }) => (
                  <div key={model}>
                    <dt>
                      {model}{' '}
                      <small>
                        {
                          {
                            LIFO: 'Newest funds first',
                            FIFO: 'Oldest funds first',
                            HAIRCUT: 'Proportional share',
                          }[model]
                        }
                      </small>
                    </dt>
                    <dd>
                      {allocation!.unavailable
                        ? 'Unknown'
                        : formatAmount(
                            allocation!.amount,
                            event.asset.decimals,
                            event.asset.decimals,
                          ) +
                          ' ' +
                          event.asset.symbol}
                      {allocation!.status === 'uncertain' &&
                      values.some((v) => v.allocation?.status === 'calculated')
                        ? ' *'
                        : ''}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {differs && (
            <div className="model-explanation">
              <b>Why the estimates differ</b>
              <p>
                {!onPath && context?.receipt && (
                  <>
                    Before this payment the sender also{' '}
                    <a
                      href={'https://solscan.io/tx/' + context.receipt.signature}
                      target="_blank"
                      rel="noreferrer"
                    >
                      received{' '}
                      {formatAmount(
                        context.receipt.amount,
                        event.asset.decimals,
                        event.asset.decimals,
                      )}{' '}
                      {event.asset.symbol} ↗
                    </a>
                    .{' '}
                  </>
                )}
                LIFO draws on newer funds, FIFO on older funds. Haircut splits the payment in
                proportion to the balance remaining from each source.
              </p>
            </div>
          )}
          {reasons.map((r) => (
            <p className="attribution-reason" key={r}>
              Uncertain · {r}
            </p>
          ))}
          {[...intervals.values()].map(({ model, gap }) => {
            const page = checkpoint(gap);
            return (
              <div key={gap.address + '/' + gap.fromSlot + '/' + gap.toSlot}>
                {page?.status === 'partial' && (
                  <p role="status">
                    {page.transactions} transactions checked · {page.reason}
                  </p>
                )}
                {onVerify && (
                  <button
                    className="secondary"
                    type="button"
                    disabled={disabled}
                    onClick={() => onVerify(event, model)}
                  >
                    {disabled
                      ? 'Please wait…'
                      : page?.cursor
                        ? 'Continue history check'
                        : 'Verify wallet history'}{' '}
                    · {short(gap.address)}
                  </button>
                )}
              </div>
            );
          })}
          {s.coverage
            .filter((c) => c.checkedForEvent === event.id && c.status === 'complete')
            .map((c) => (
              <p key={c.address + '/' + c.fromSlot + '/' + c.toSlot} className="muted">
                History verified · {short(c.address)} · slots {c.fromSlot}–{c.toSlot}
              </p>
            ))}
          {checks.map((c) => (
            <HistoryChange
              key={s.id + '/' + event.id + '/' + c.address + '/' + c.comparison!.lastRevision}
              coverage={c}
              s={s}
              event={event}
            />
          ))}
        </>
      ) : (
        !onPath && (
          <p>
            {s.rootEventId
              ? 'Outside the traced interval'
              : 'Choose an origin to compare tracked amounts.'}
          </p>
        )
      )}
    </section>
  );
}

function HistoryChange({ coverage, s, event }: { coverage: Coverage; s: Snapshot; event: Event }) {
  const report = coverage.comparison!;
  const [page, setPage] = useState<StepPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const models = ['LIFO', 'FIFO', 'HAIRCUT'] as const;
  async function loadSteps() {
    if (loading || page?.next === null) return;
    setLoading(true);
    setError('');
    try {
      const base = location.pathname.startsWith('/share/')
        ? '/public/' + encodeURIComponent(location.pathname.split('/')[2])
        : '/traces/' + s.id;
      const query = new URLSearchParams({
        revision: String(report.lastRevision),
        event: event.id,
        address: coverage.address,
        offset: String(page?.next ?? 0),
      });
      const next = await api<StepPage>(base + '/evidence-steps?' + query);
      setPage({ ...next, steps: [...(page?.steps ?? []), ...next.steps] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  const signatures = new Set(report.added);
  const added = s.transactions
    .filter((t) => signatures.has(t.signature))
    .sort((a, b) => a.slot - b.slot || (a.index ?? 0) - (b.index ?? 0));
  const later = (tx: Snapshot['transactions'][number]) =>
    tx.slot > event.slot ||
    (tx.slot === event.slot &&
      tx.index !== null &&
      event.transactionIndex !== null &&
      tx.index > event.transactionIndex);
  const subsequent = added.filter(later);
  const inRange = added.filter((tx) => !later(tx));
  const fmt = (v: string) => formatAmount(v, event.asset.decimals, event.asset.decimals);
  return (
    <section className="history-change" aria-label="History comparison">
      <b>History check · {event.asset.symbol}</b>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>Before</th>
            <th>{coverage.status === 'complete' ? 'After' : 'So far'}</th>
          </tr>
        </thead>
        <tbody>
          {(['LIFO', 'FIFO', 'HAIRCUT'] as const).map((m) => (
            <tr key={m}>
              <th>{m}</th>
              <td>{fmt(report.before[m])}</td>
              <td>{fmt(report.after[m])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details
        onToggle={(e) => {
          if (e.currentTarget.open && !page && !loading) void loadSteps();
        }}
      >
        <summary>Step-by-step calculation ({inRange.length})</summary>
        <p>
          Each step adds one transaction to the known history and recalculates the same payment.
          Changes are relative to the preceding step.
        </p>
        {page && models.some((m) => page.baseline[m] !== report.before[m]) && (
          <div>
            Updated opening evidence ·{' '}
            {models.map((m) => m + ' ' + fmt(page.baseline[m])).join(' · ')} {event.asset.symbol}
          </div>
        )}
        <small>
          Revisions {report.firstRevision} → {report.lastRevision}
        </small>
        {page?.steps.map((step, i) => {
          return (
            <div key={step.signature} className="history-entry">
              <a href={'https://solscan.io/tx/' + step.signature} target="_blank" rel="noreferrer">
                {i + 1}. Slot {step.slot} · {short(step.signature)} ↗
              </a>
              {step.movements.map((e) => (
                <div key={e.id}>
                  {e.kind} · {formatAmount(e.amount, e.asset.decimals, e.asset.decimals)}{' '}
                  {e.asset.symbol} · {short(e.sourceOwner ?? e.source)} →{' '}
                  {short(e.targetOwner ?? e.target)}
                </div>
              ))}
              <table aria-label={'Step ' + (i + 1) + ' attribution'}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Attributed</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m) => (
                    <tr key={m}>
                      <th>{m}</th>
                      <td>{fmt(step.totals[m])}</td>
                      <td>
                        {BigInt(step.delta[m]) > 0n ? '+' : ''}
                        {fmt(step.delta[m])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {step.balanceGap && (
                <p className="attribution-reason">
                  A balance gap remains in this replay. The calculation uses the next recorded
                  opening balance.
                </p>
              )}
            </div>
          );
        })}
        {loading && <p role="status">Calculating…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && (error || (page && page.next !== null)) && (
          <button className="secondary" onClick={() => void loadSteps()}>
            {error ? 'Retry' : 'Show more steps'}
          </button>
        )}
      </details>
      {subsequent.length > 0 && (
        <details>
          <summary>After this payment ({subsequent.length})</summary>
          {subsequent.map((t) => (
            <div key={t.signature}>
              <a href={'https://solscan.io/tx/' + t.signature} target="_blank" rel="noreferrer">
                Slot {t.slot} · {short(t.signature)} ↗
              </a>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}

import { useMemo } from 'react';
import { fundOutcome, models, type Amounts } from '../../../packages/core/outcome';
import {
  formatAmount,
  short,
  type Asset,
  type Event,
  type Model,
  type Snapshot,
} from '../../../packages/core/types';

export function Outcome({ s, inspect }: { s: Snapshot; inspect: (event: Event) => void }) {
  const report = useMemo(() => fundOutcome(s), [s]);
  const amount = (n: bigint, asset: Asset) =>
    formatAmount(n.toString(), asset.decimals, asset.decimals);
  const cells = (values: Amounts, asset: Asset, uncertain?: Set<Model>) =>
    models.map((m) => (
      <td key={m} data-model={m}>
        {amount(values[m], asset)}
        {uncertain?.has(m) && <span aria-label="uncertain"> *</span>}
      </td>
    ));
  const eventLink = (e: Event, label?: string) => (
    <button type="button" key={e.id} onClick={() => inspect(e)}>
      {label && <b>{label} · </b>}
      {short(e.sourceOwner ?? e.source)} → {short(e.targetOwner ?? e.target)} ·{' '}
      {formatAmount(e.amount, e.asset.decimals, e.asset.decimals)} {e.asset.symbol}
    </button>
  );
  return (
    <div className="fund-outcome">
      <p>
        Origin{' '}
        <strong>
          {formatAmount(s.rootAmount, report.root.asset.decimals, report.root.asset.decimals)}{' '}
          {report.root.asset.symbol}
        </strong>{' '}
        · Loaded history through slot {s.cutoffSlot.toLocaleString('en-US')}
      </p>
      <p className="muted">
        Each column applies one allocation model to the same history. Figures include fees and burns
        where shown. * marks uncertain accounting.
      </p>
      {report.incidentTransfers.length > 0 && (
        <section>
          <h3>Direct payments to incident addresses</h3>
          {report.incidentTransfers.map((e) => (
            <div key={e.id}>
              {eventLink(e)}
              <p>
                From the selected origin ·{' '}
                {models
                  .map(
                    (m) =>
                      m +
                      ' ' +
                      formatAmount(
                        report.results[m].allocations[e.id].amount,
                        e.asset.decimals,
                        e.asset.decimals,
                      ),
                  )
                  .join(' · ')}{' '}
                {e.asset.symbol}
              </p>
              {[
                ...new Set(
                  models.map((m) => report.results[m].allocations[e.id].reason).filter(Boolean),
                ),
              ].map((r) => (
                <p className="attribution-reason" key={r}>
                  {r}
                </p>
              ))}
            </div>
          ))}
        </section>
      )}
      {report.totals.map((total) => (
        <section key={total.asset.id}>
          <h3>{total.asset.symbol}</h3>
          {total.asset.mint !== total.asset.symbol && (
            <small className="mono">{total.asset.mint}</small>
          )}
          <div className="outcome-scroll">
            <table>
              <thead>
                <tr>
                  <th>Final allocation</th>
                  {models.map((m) => (
                    <th key={m}>{m}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...total.buckets.values()].map((b) => (
                  <tr key={b.category}>
                    <th>{b.category}</th>
                    {cells(b.values, total.asset, b.uncertain)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Accounted for</th>
                  {cells(total.values, total.asset, total.uncertain)}
                </tr>
                {models.some((m) => total.missing[m] > 0n) && (
                  <tr>
                    <th>Unlocated after history gaps</th>
                    {cells(total.missing, total.asset)}
                  </tr>
                )}
              </tfoot>
            </table>
          </div>
          <details>
            <summary>Account breakdown and transactions</summary>
            <div className="outcome-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    {models.map((m) => (
                      <th key={m}>{m}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.holdings
                    .filter((r) => r.asset.id === total.asset.id)
                    .map((r) => (
                      <tr key={r.account}>
                        <th>
                          <details>
                            <summary>
                              {r.label ?? short(r.account)}
                              <small>{r.category}</small>
                            </summary>
                            <p className="mono">{r.account}</p>
                            {r.owner !== r.account && <p>Owner · {short(r.owner)}</p>}
                            <p>
                              {s.coverage.some(
                                (c) =>
                                  (c.address === r.account || c.address === r.owner) &&
                                  c.status === 'complete' &&
                                  c.fromSlot <= report.root.slot &&
                                  c.toSlot >= s.cutoffSlot,
                              )
                                ? 'History window covered'
                                : 'Full account window unverified'}
                            </p>
                            {r.events.map((e) => eventLink(e))}
                          </details>
                        </th>
                        {cells(r.values, total.asset, r.uncertain)}
                      </tr>
                    ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th>Accounted for</th>
                    {cells(total.values, total.asset)}
                  </tr>
                </tfoot>
              </table>
            </div>
          </details>
        </section>
      ))}
      {!report.holdings.length && <p>No remaining attributed balance in loaded accounts.</p>}
      {report.firstDifference && (
        <section>
          <h3>First model difference</h3>
          {eventLink(report.firstDifference)}
          <p>
            {models
              .map(
                (m) =>
                  m +
                  ' ' +
                  formatAmount(
                    report.results[m].allocations[report.firstDifference!.id]?.amount ?? '0',
                    report.firstDifference!.asset.decimals,
                    report.firstDifference!.asset.decimals,
                  ),
              )
              .join(' · ')}{' '}
            {report.firstDifference.asset.symbol}
          </p>
        </section>
      )}
      {report.boundaries.length > 0 && (
        <details>
          <summary>Swap and bridge evidence ({report.boundaries.length})</summary>
          {report.boundaries.map((b) => eventLink(b.event, b.label))}
        </details>
      )}
      {[...new Set(models.flatMap((m) => report.results[m].warnings))].map((w) => (
        <p className="notice" key={w}>
          {w}
        </p>
      ))}
    </div>
  );
}

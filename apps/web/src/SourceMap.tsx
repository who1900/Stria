import { TokenIcon } from './TokenIcon';
import { useMemo } from 'react';
import {
  sourceBalance,
  branches,
  contributions,
  inventory,
} from '../../../packages/core/reverse-amounts';
import { formatAmount, short, type Snapshot, type Event } from '../../../packages/core/types';
import './source-map.css';
export function SourceMap({
  s,
  open,
  more,
  checking,
}: {
  s: Snapshot;
  open: (e: Event) => void;
  more?: () => void;
  checking: boolean;
}) {
  const root = s.view.reverseTrace?.start,
    { events, tx } = inventory(s),
    links = branches(s),
    labels = contributions(s);
  if (!root || !events.has(root)) return <p>Target unavailable</p>;
  const target = events.get(root)!;
  const ledgers = new Map(s.view.reverseLedgers?.map((l) => [l.id, l]));
  const native = [...ledgers.values()].some((l) => l.swap || l.account?.details.length);
  const spacing = native ? 154 : 96;
  const sol = (v: bigint) => formatAmount(String(v), 9, 9);
  function transactionCosts(e: Event) {
    const t = tx.get(e.signature);
    if (!t) return '';
    const returns = t.events
      .filter((x) => x.kind === 'close')
      .reduce((v, x) => v + BigInt(x.amount), 0n);
    return (
      'Tx fee ' +
      sol(BigInt(t.fee)) +
      ' SOL' +
      (returns ? ' · returned on close ' + sol(returns) + ' SOL' : '')
    );
  }
  function costs(id: string) {
    const l = ledgers.get(id);
    if (!l?.account) return;
    function sum(kind: string) {
      return l!
        .account!.details.filter((x) => x.kind === kind)
        .reduce((v, x) => {
          const n = BigInt(l!.changes[x.at]);
          return kind === 'close' ? v + (n > 0n ? n : 0n) : v - (n < 0n ? n : 0n);
        }, 0n);
    }
    const fees = sum('fee'),
      tips = sum('tip'),
      rent = sum('rent'),
      refund = sum('close');
    if (!fees && !tips && !rent && !refund) return;
    const failed = l.account.details
      .filter((x) => x.kind === 'fee' && x.failed)
      .reduce((v, x) => v - BigInt(l.changes[x.at]), 0n);
    return (
      sol(fees) +
      ' SOL fees' +
      (failed ? ' (including ' + sol(failed) + ' on failed transactions)' : '') +
      ' · ' +
      (tips ? sol(tips) + ' tips · ' : '') +
      sol(rent) +
      ' account funding · ' +
      sol(refund) +
      ' returned on close'
    );
  }
  const center = native ? 70 : 42;
  function caption(e: Event) {
    if (ledgers.get(e.id)?.swap) return ledgers.get(e.id)?.swap?.protocol + ' swap';
    if (e.kind === 'unwrap') return 'WSOL → SOL';
    if (e.kind === 'wrap') return 'SOL → WSOL';
    if (e.kind === 'close') return 'Account close · SOL returned';
    if (e.kind === 'rent') return 'Account funding';
    if ([...ledgers.values()].some((l) => l.swap?.inputs.includes(e.id))) return 'Swap input';
    return e.id === root ? 'Target' : 'Transfer';
  }
  const nodes: { e: Event; x: number; y: number; depth: number }[] = [],
    paths: string[] = [],
    seen = new Set<string>();
  let row = 0,
    max = 0;
  function visit(e: Event, depth: number) {
    max = Math.max(max, depth);
    const ids = seen.has(e.id) ? [] : [...(links.get(e.id) ?? [])];
    seen.add(e.id);
    const children = ids.map((id) => events.get(id)).filter((c) => !!c);
    const ys: number[] = [];
    const n = { e, x: -depth * 280, y: 0, depth };
    nodes.push(n);
    for (const child of children) if (!seen.has(child.id)) ys.push(visit(child, depth + 1));
    n.y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : row++ * spacing;
    for (const y of ys)
      paths.push(
        'M ' +
          (n.x - 56) +
          ' ' +
          (y + center) +
          ' C ' +
          (n.x - 24) +
          ' ' +
          (y + center) +
          ' ' +
          (n.x - 32) +
          ' ' +
          (n.y + center) +
          ' ' +
          (n.x - 5) +
          ' ' +
          (n.y + center),
      );
    return n.y;
  }
  visit(target, 0);
  const amount = (e: Event) =>
    formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
  return (
    <section className={native ? 'source-tree native-tree' : 'source-tree'}>
      <p>
        Estimated contribution to <strong>{amount(target)}</strong> ·{' '}
        {short(target.sourceOwner ?? target.source, 6)} →{' '}
        {short(target.targetOwner ?? target.target, 6)}
      </p>
      <small>
        Bold amounts show the original movements. All three estimates are in {target.asset.symbol}{' '}
        at the target. Successive hops overlap. Other receipts and opening balances may contribute.
        Select a payment to inspect it.
      </small>
      <SourceBalance s={s} inspect={open} more={more} checking={checking} />
      {native && (
        <details className="native-costs">
          <summary>Fees and account returns · estimates below in {target.asset.symbol}</summary>
          {[...ledgers.values()].map((l) => {
            const value = costs(l.id);
            return (
              value && (
                <p key={l.id}>
                  {short(events.get(l.id)?.source ?? '')} · {value}
                </p>
              )
            );
          })}
          <small>
            Fees include priority. Close returns exclude unwrapped principal. Totals cover each
            checked account interval through its payment. Intervals can overlap. Restored rent can
            carry earlier funds. For a single close, the model books the reserve before the
            unwrapped principal. Swap inputs are mapped to output at the executed ratio.
          </small>
        </details>
      )}
      {costs(root) && <small className="source-cost-line">Target account · {costs(root)}</small>}
      {native && !costs(root) && (
        <small className="source-cost-line">
          Target transaction · {transactionCosts(target)} (whole transaction)
        </small>
      )}
      <div className="source-scroll">
        <div className="source-field" style={{ width: max * 280 + 224, height: row * spacing }}>
          <svg width="100%" height="100%" aria-hidden="true">
            <defs>
              <marker
                id="source-tip"
                markerWidth="6"
                markerHeight="6"
                refX="5"
                refY="3"
                orient="auto"
              >
                <path d="M0 0L6 3L0 6" fill="var(--line-active)" />
              </marker>
            </defs>
            <g transform={'translate(' + max * 280 + ' 0)'}>
              {paths.map((d, i) => (
                <path
                  key={i}
                  d={d}
                  fill="none"
                  stroke="var(--line-active)"
                  strokeWidth="1.5"
                  markerEnd="url(#source-tip)"
                />
              ))}
            </g>
          </svg>
          {nodes.map(({ e, x, y, depth }) => (
            <button
              key={e.id}
              style={
                {
                  left: x + max * 280,
                  top: y,
                  '--depth': Math.min(depth, 4),
                } as React.CSSProperties
              }
              title={'Hop ' + depth + ' · ' + e.signature + '\n' + transactionCosts(e)}
              onClick={() => open(e)}
            >
              <small>
                {short(
                  e.kind === 'unwrap' || e.kind === 'close'
                    ? e.source
                    : (e.sourceOwner ?? e.source),
                  5,
                )}{' '}
                → {short(e.kind === 'wrap' ? e.target : (e.targetOwner ?? e.target), 5)}
              </small>
              {native && (
                <small className="source-role">
                  {caption(e)} · {e.signature.slice(0, 6)}
                </small>
              )}
              <strong>
                <TokenIcon event={e} time={e.time} asset={e.asset} />
                {amount(e)}
              </strong>
              {depth ? (
                <span>
                  {labels
                    .get(e.id)
                    ?.split(' · ')
                    .map((v) => (
                      <span key={v}>
                        {v.split(' ')[0]}
                        <b>{v.split(' ')[1]}</b>
                      </span>
                    ))}
                </span>
              ) : (
                <small>Selected payment</small>
              )}
            </button>
          ))}
        </div>
      </div>
      <small>
        Account history ·{' '}
        {[...labels.values()].some((v) => v.includes('?')) ||
        s.view.reverseLedgers?.some((l) => !l.done || l.error)
          ? 'Partial coverage'
          : 'Selected intervals checked'}{' '}
        · * upper limit rounds to zero at token precision · ≤ upper limit · ? missing evidence,
        unverified account return or multiple paths. Each spend rounds down independently.
      </small>
    </section>
  );
}
export function SourceBalance({
  s,
  compact = false,
  more,
  checking,
  inspect,
}: {
  s: Snapshot;
  inspect?: (e: Event) => void;
  compact?: boolean;
  more?: () => void;
  checking?: boolean;
}) {
  const b = useMemo(
    () => sourceBalance(s),
    [s.transactions, s.view.reverseTrace, s.view.reverseLedgers],
  );
  if (!b) return null;
  const scan = s.view.reverseTrace?.receiptScan;
  const fmt = (v: bigint | null) =>
    v === null ? '?' : formatAmount(String(v), b.target.asset.decimals, b.target.asset.decimals);
  const sender = b.largest?.sourceOwner ?? b.largest?.source;
  const label = s.labels.find((x) => x.address === sender);
  const incomplete =
    b.count < b.selected || b.rows.some((r) => r.remaining === null || r.remaining > 0n);
  return (
    <section
      className={'source-balance' + (compact ? ' balance-strip' : '')}
      aria-label="Payment balance"
    >
      <div className="balance-heading">
        <strong>
          {fmt(b.total)} {b.target.asset.symbol}
        </strong>
        <span>
          {b.count} of {b.selected} direct {b.converted ? 'inputs' : 'receipts'} counted
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>Explained</th>
            <th>Unassigned</th>
          </tr>
        </thead>
        <tbody>
          {b.rows.map((r) => (
            <tr key={r.model}>
              <th>{r.model}</th>
              <td>{fmt(r.explained)}</td>
              <td>{fmt(r.remaining)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!compact && (
        <div className="balance-help">
          <small>
            Direct receipts are counted together once. Rounding can differ from individual
            estimates. A zero remainder explains this payment at the first hop. Earlier origins may
            still be unknown.
          </small>
          {scan && (
            <small>
              {scan.scanned.toLocaleString()} records searched without the minimum.{' '}
              {scan.finished
                ? 'Reached the start of this balance or the end of available history.'
                : 'Older receipts may remain.'}
            </small>
          )}
          {more && incomplete && !b.converted && !scan?.finished && (
            <button className="secondary" disabled={checking} onClick={more}>
              {checking
                ? 'Checking receipts…'
                : scan
                  ? 'Check older receipts'
                  : 'Include smaller and repeated receipts'}
            </button>
          )}
        </div>
      )}
      {!compact && b.largest && (
        <div className="balance-detail">
          <button className="link" onClick={() => inspect?.(b.largest!)}>
            Largest added receipt · {fmt(BigInt(b.largest.amount))} {b.target.asset.symbol} from{' '}
            {short(b.largest.sourceOwner ?? b.largest.source, 7)} ↗
          </button>
          <small className="receipt-evidence">
            {b.largest.time != null &&
              new Date(b.largest.time * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'}
            <a
              href={'https://solscan.io/tx/' + encodeURIComponent(b.largest.signature)}
              target="_blank"
              rel="noreferrer"
            >
              Transaction ↗
            </a>
            {label &&
              (/^https:\/\//i.test(label.source ?? '') ? (
                <a href={label.source} target="_blank" rel="noreferrer">
                  {label.label} ↗
                </a>
              ) : (
                label.label
              ))}
          </small>
          <small>
            Each addition shows how much more of the payment it explains, starting with the largest
            new receipt.
          </small>
          <table>
            <thead>
              <tr>
                <th>Model</th>
                <th>Original</th>
                <th>+ largest</th>
                <th>+ other {b.extra - 1}</th>
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r) => (
                <tr key={r.model}>
                  <th>{r.model}</th>
                  <td>{fmt(r.before)}</td>
                  <td>{fmt(r.main)}</td>
                  <td>{fmt(r.others)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

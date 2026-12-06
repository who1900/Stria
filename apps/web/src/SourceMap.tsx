import { branches, contributions, inventory } from '../../../packages/core/reverse-amounts';
import { formatAmount, short, type Snapshot, type Event } from '../../../packages/core/types';
import './source-map.css';
export function SourceMap({ s, open }: { s: Snapshot; open: (e: Event) => void }) {
  const root = s.view.reverseTrace?.start,
    { events } = inventory(s),
    links = branches(s),
    labels = contributions(s);
  if (!root || !events.has(root)) return <p>Target unavailable</p>;
  const target = events.get(root)!;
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
    n.y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : row++ * 96;
    for (const y of ys)
      paths.push(
        'M ' +
          (n.x - 56) +
          ' ' +
          (y + 42) +
          ' C ' +
          (n.x - 24) +
          ' ' +
          (y + 42) +
          ' ' +
          (n.x - 32) +
          ' ' +
          (n.y + 42) +
          ' ' +
          (n.x - 5) +
          ' ' +
          (n.y + 42),
      );
    return n.y;
  }
  visit(target, 0);
  const amount = (e: Event) =>
    formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
  return (
    <section className="source-tree">
      <p>
        Estimated contribution to <strong>{amount(target)}</strong> ·{' '}
        {short(target.sourceOwner ?? target.source, 6)} →{' '}
        {short(target.targetOwner ?? target.target, 6)}
      </p>
      <small>
        Bold amounts were transferred. The three estimates follow each receipt to the target.
        Successive hops overlap. Other receipts and opening balances may contribute. Select a
        payment to inspect it.
      </small>
      <div className="source-scroll">
        <div className="source-field" style={{ width: max * 280 + 224, height: row * 96 }}>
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
              title={'Hop ' + depth + ' � ' + e.signature}
              onClick={() => open(e)}
            >
              <small>
                {depth ? 'Hop ' + depth : 'Target'} · {short(e.sourceOwner ?? e.source, 4)} →{' '}
                {short(e.targetOwner ?? e.target, 4)}
              </small>
              <strong>{amount(e)}</strong>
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
        Indexed SPL history ·{' '}
        {s.view.reverseLedgers?.some((l) => !l.done || l.error)
          ? 'Partial coverage'
          : 'Selected intervals checked'}{' '}
        · * upper limit rounds to zero at token precision · ≤ upper limit · ? unresolved or multiple
        paths. Each spend rounds down independently.
      </small>
    </section>
  );
}

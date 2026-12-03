import dagre from '@dagrejs/dagre';
import { ExternalLink, Wallet, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import type { CaseOpening } from '../../../packages/core/case-opening';
import { formatAmount, short } from '../../../packages/core/types';
import { useCompactLayout } from './CompactSlot';

type Movement = CaseOpening['movements'][number];
type Point = { x: number; y: number };
const amount = (m: Movement) => formatAmount(m.amount, m.decimals, m.decimals);

function curve(points: Point[]) {
  let path = `M ${points[0].x} ${points[0].y}`;
  // Interpolate through the label anchor so its button sits on the arrow even on a bend.
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i],
      end = points[i + 1];
    const before = points[i - 1] ?? start,
      after = points[i + 2] ?? end;
    path += ` C ${start.x + (end.x - before.x) / 6} ${start.y + (end.y - before.y) / 6} ${end.x - (after.x - start.x) / 6} ${end.y - (after.y - start.y) / 6} ${end.x} ${end.y}`;
  }
  return path;
}

// A same-owner movement must leave and re-enter the actual wallet. The rank layout's
// self-edge control points describe the label's bounds rather than the wallet's border.
function selfCurve(
  node: Point,
  label: Point,
  width: number,
  labelWidth: number,
  vertical: boolean,
) {
  if (vertical) {
    const side = label.x >= node.x ? 1 : -1;
    const x = node.x + side * (width / 2 - 3),
      y = node.y;
    const outer = label.x + side * (labelWidth / 2 - 2);
    return `M ${x} ${y - 13} C ${x + side * 18} ${y - 37} ${outer} ${y - 36} ${outer} ${y} S ${x + side * 18} ${y + 37} ${x} ${y + 13}`;
  }
  const side = label.y >= node.y ? 1 : -1;
  const x = node.x,
    y = node.y + side * 17;
  const outer = label.y + side * 23,
    spread = labelWidth / 2;
  return `M ${x - spread / 2} ${y} C ${x - spread} ${y + side * 12} ${x - spread} ${outer} ${x} ${outer} S ${x + spread} ${y + side * 12} ${x + spread / 2} ${y}`;
}

function layoutMovements(movements: Movement[], compact: boolean) {
  const graph = new dagre.graphlib.Graph({ multigraph: true }).setGraph({
    rankdir: compact ? 'TB' : 'LR',
    nodesep: compact ? 11 : 30,
    ranksep: compact ? 35 : 38,
    edgesep: 12,
    marginx: 8,
    marginy: 13,
  });
  const nodeWidth = compact ? 90 : 104,
    edgeWidth = compact ? 105 : 124;
  for (const m of movements) {
    for (const [address, label] of [
      [m.source, m.sourceLabel],
      [m.target, m.targetLabel],
    ] as const) {
      if (!graph.hasNode(address)) graph.setNode(address, { width: nodeWidth, height: 36, label });
    }
    graph.setEdge(m.source, m.target, { width: edgeWidth, height: 44, labelpos: 'c' }, m.id);
  }
  dagre.layout(graph);
  const bounds = graph.graph();
  return {
    width: Math.ceil(bounds.width),
    height: Math.ceil(bounds.height),
    nodeWidth,
    edgeWidth,
    nodes: graph
      .nodes()
      .map((address) => ({ address, ...(graph.node(address) as Point & { label?: string }) })),
    edges: movements.map((movement) => {
      const edge = graph.edge(movement.source, movement.target, movement.id);
      const path =
        movement.source === movement.target
          ? selfCurve(graph.node(movement.source), edge, nodeWidth, edgeWidth, compact)
          : curve(edge.points);
      return { movement, x: edge.x as number, y: edge.y as number, path };
    }),
  };
}

function TransferDetails({
  movement: m,
  dismiss,
  id,
}: {
  movement: Movement;
  dismiss: () => void;
  id: string;
}) {
  const stamp = m.time != null ? new Date(m.time * 1000).toISOString() : undefined;
  return (
    <section
      className="opening-detail"
      id={id}
      aria-label="Transfer details"
      data-opening-detail={m.id}
    >
      <header>
        <div>
          <span className="eyebrow">{m.kind}</span>
          <strong data-opening-amount>
            {amount(m)} {m.symbol}
          </strong>
        </div>
        <button aria-label="Close transfer details" onClick={dismiss}>
          <X size={18} />
        </button>
      </header>
      <dl>
        {(
          [
            ['From', m.source, m.sourceLabel],
            ['To', m.target, m.targetLabel],
          ] as const
        ).map(([side, address, label]) => (
          <div key={side}>
            <dt>{side}</dt>
            <dd>
              {label && <span className="opening-account-label">{label}</span>}
              <code>{address}</code>
            </dd>
          </div>
        ))}
        {stamp && (
          <div>
            <dt>Time</dt>
            <dd>
              <time dateTime={stamp}>{stamp.slice(0, 19).replace('T', ' ')} UTC</time>
            </dd>
          </div>
        )}
        <div>
          <dt>Signature</dt>
          <dd>
            <a
              href={'https://solscan.io/tx/' + m.signature}
              target="_blank"
              rel="noreferrer"
              title={m.signature}
            >
              <code>{short(m.signature, 8)}</code>
              <span>Solscan</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function OpeningMap({
  preview,
  onChoose,
  onDismissChoice,
}: {
  preview: CaseOpening;
  onChoose?: (id: string) => void;
  onDismissChoice?: () => void;
}) {
  const compact = useCompactLayout();
  const layout = useMemo(
    () => layoutMovements(preview.movements, compact),
    [preview.movements, compact],
  );
  const [selected, setSelected] = useState<string>();
  const movement = preview.movements.find((m) => m.id === selected);
  const stage = useRef<HTMLDivElement>(null);
  const domId = useId(),
    head = domId + '-head',
    activeHead = domId + '-active',
    detail = domId + '-detail';
  const select = (id: string) => {
    setSelected(id);
    onChoose?.(id);
  };
  const dismiss = () => {
    if (selected)
      stage.current
        ?.querySelector<HTMLElement>('[data-opening-event="' + CSS.escape(selected) + '"]')
        ?.focus({ preventScroll: true });
    setSelected(undefined);
    onDismissChoice?.();
  };
  return (
    <div
      className="opening-workspace"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && movement) {
          e.preventDefault();
          dismiss();
        }
      }}
    >
      <section
        className="opening-route"
        aria-label="Saved route map"
        data-saved-total={preview.total}
      >
        <div className="opening-route-head">
          <strong>
            {preview.scope === 'Saved path'
              ? 'Saved route'
              : preview.scope === 'Recorded movement'
                ? 'Recorded activity'
                : preview.scope}
          </strong>
          <span>
            {preview.movements.length}
            {preview.scopeCount > preview.movements.length &&
              ' of ' + preview.scopeCount.toLocaleString()}{' '}
            {preview.scopeCount === 1 ? 'movement' : 'movements'}
          </span>
        </div>
        <div className="opening-scroll" ref={stage}>
          <div className="opening-drawing" style={{ width: layout.width, height: layout.height }}>
            <svg
              className="opening-lines"
              width={layout.width}
              height={layout.height}
              aria-hidden="true"
            >
              <defs>
                {[head, activeHead].map((id, i) => (
                  <marker
                    id={id}
                    key={id}
                    markerUnits="userSpaceOnUse"
                    markerWidth="9"
                    markerHeight="8"
                    refX="9"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M0,0 L9,4 L0,8 Z" fill={i ? 'var(--opening-active)' : 'var(--line)'} />
                  </marker>
                ))}
              </defs>
              {layout.edges.map(({ movement: m, path }) => (
                <g key={m.id}>
                  <path
                    d={path}
                    markerEnd={'url(#' + (selected === m.id ? activeHead : head) + ')'}
                    className={'opening-wire' + (selected === m.id ? ' selected' : '')}
                  />
                  <path d={path} className="opening-wire-hit" onClick={() => select(m.id)} />
                </g>
              ))}
            </svg>
            {layout.nodes.map(({ address, label, x, y }) => (
              <div
                key={address}
                className="opening-node"
                data-endpoint={
                  (movement && [movement.source, movement.target].includes(address)) || undefined
                }
                style={{ left: x, top: y, width: layout.nodeWidth }}
                title={label ? label + ' · ' + address : address}
              >
                <Wallet size={14} aria-hidden="true" />
                <span>{short(address, 4)}</span>
              </div>
            ))}
            {layout.edges.map(({ movement: m, x, y }, i) => (
              <button
                key={m.id}
                className="opening-transfer"
                data-opening-event={m.id}
                style={{ left: x, top: y, width: layout.edgeWidth }}
                aria-expanded={selected === m.id}
                aria-controls={selected === m.id ? detail : undefined}
                aria-label={
                  'Movement ' +
                  (i + 1) +
                  ', ' +
                  amount(m) +
                  ' ' +
                  m.symbol +
                  ', from ' +
                  short(m.source) +
                  ' to ' +
                  short(m.target)
                }
                title={amount(m) + ' ' + m.symbol + ' · ' + m.kind}
                onClick={() => select(m.id)}
              >
                <span className="opening-price">
                  <strong>{amount(m)}</strong>
                  <small>{m.kind === 'transfer' ? m.symbol : m.kind + ' · ' + m.symbol}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
      </section>
      {movement && <TransferDetails id={detail} movement={movement} dismiss={dismiss} />}
    </div>
  );
}

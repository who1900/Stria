import { useMemo, useState, useId } from 'react';
import dagre from '@dagrejs/dagre';
import type { SaleAlert } from '../../../packages/core/sale-alerts';
import { formatAmount, short, type Event } from '../../../packages/core/types';
type Lot = SaleAlert['issuance'][number];
type Payment = { event: Event; amounts: string[] };
type EdgeInfo = { from: string; to: string; events: Event[]; amounts: bigint[] };
const owner = (e: Event) => e.targetOwner ?? e.target;
const raw = (e: Event, n: string | bigint) =>
  formatAmount(String(n), e.asset.decimals, e.asset.decimals);
export function IssuanceMap({
  lot,
  sale,
  payment,
}: {
  lot: Lot;
  sale: SaleAlert;
  payment?: Payment;
}) {
  const marker = useId().replace(/:/g, ''),
    [chosen, choose] = useState('');
  const { g, edges } = useMemo(() => {
    const g = new dagre.graphlib.Graph()
      .setGraph({ rankdir: 'LR', nodesep: 22, ranksep: 44, marginx: 14, marginy: 16 })
      .setDefaultEdgeLabel(() => ({}));
    const edges = new Map<string, EdgeInfo>();
    function node(id: string, address: string, role: string) {
      if (!g.hasNode(id)) g.setNode(id, { width: 106, height: 36, label: short(address, 4), role });
    }
    function edge(from: string, to: string, e: Event, n: string[]) {
      const key = from + '>' + to,
        group = edges.get(key) ?? { from, to, events: [], amounts: [0n, 0n, 0n] };
      group.events.push(e);
      n.forEach((v, i) => (group.amounts[i] += BigInt(v)));
      edges.set(key, group);
      g.setEdge(from, to);
    }
    node(owner(lot.event), owner(lot.event), 'Issue recipient');
    node(sale.owner, sale.owner, 'Seller');
    for (const h of lot.hops) {
      const from = h.event.sourceOwner ?? h.event.source,
        to = owner(h.event);
      node(from, from, 'Wallet');
      node(to, to, 'Wallet');
      edge(from, to, h.event, h.amounts);
    }
    node('sale', sale.action.protocol, 'Sale');
    g.node('sale').label = sale.action.protocol;
    node('receipt', owner(sale.received), 'Proceeds');
    edge(sale.owner, 'sale', sale.sold, lot.amounts);
    edge('sale', 'receipt', sale.received, lot.proceeds);
    if (payment) {
      node('payment', owner(payment.event), 'Onward payment');
      edge('receipt', 'payment', payment.event, payment.amounts);
    }
    dagre.layout(g);
    return { g, edges };
  }, [lot, sale, payment]);
  const selected = edges.get(chosen) ?? edges.get(sale.owner + '>sale')!,
    asset = selected.events[0];
  const total = selected.events.reduce((n, e) => n + BigInt(e.amount), 0n),
    size = g.graph();
  return (
    <div className="issuance-map">
      <div className="issuance-overview">
        <div>
          <small>Sold</small>
          <b>
            {raw(sale.sold, sale.sold.amount)} {sale.sold.asset.symbol}
          </b>
        </div>
        <div>
          <small>Received</small>
          <b>
            {raw(sale.received, sale.received.amount)} {sale.received.asset.symbol}
          </b>
        </div>
        {payment && (
          <div>
            <small>Largest observed onward payment with a modelled share</small>
            <b>
              {raw(payment.event, payment.event.amount)} {payment.event.asset.symbol} →{' '}
              {short(owner(payment.event))}
            </b>
          </div>
        )}
      </div>
      <div
        className="issuance-canvas"
        tabIndex={0}
        aria-label="Issuance route. Scroll to explore the diagram."
      >
        <svg
          role="group"
          aria-label="Wallets, sale and proceeds"
          viewBox={'0 0 ' + size.width + ' ' + size.height}
          style={{ minWidth: Math.min(size.width ?? 600, 760) }}
        >
          <defs>
            <marker id={marker} orient="auto" markerWidth="6" markerHeight="6" refX="5" refY="3">
              <path d="M0,0 L6,3 L0,6 Z" fill="currentColor" />
            </marker>
          </defs>
          {Array.from(edges, ([key, v]) => {
            const points = g
              .edge(v.from, v.to)
              .points.map((p: { x: number; y: number }) => p.x + ',' + p.y)
              .join(' ');
            return (
              <g
                key={key}
                role="button"
                aria-label={short(v.from) + ' to ' + short(v.to)}
                tabIndex={0}
                onClick={() => choose(key)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    choose(key);
                  }
                }}
                className={v === selected ? 'selected' : ''}
              >
                <title>
                  {raw(
                    v.events[0],
                    v.events.reduce((n, e) => n + BigInt(e.amount), 0n),
                  )}{' '}
                  {v.events[0].asset.symbol} · {v.events.length} movements
                </title>
                <polyline points={points} fill="none" stroke="transparent" strokeWidth="12" />
                <polyline
                  points={points}
                  fill="none"
                  stroke="currentColor"
                  markerEnd={'url(#' + marker + ')'}
                />
              </g>
            );
          })}
          {g.nodes().map((id) => {
            const n = g.node(id);
            return (
              <g key={id} transform={'translate(' + n.x + ' ' + n.y + ')'}>
                <rect x={-53} y={-18} width={106} height={36} rx={7} />
                <text y={-3} textAnchor="middle">
                  {n.role}
                </text>
                <text className="address" y={11} textAnchor="middle">
                  {n.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <label>
        Inspect connection
        <select value={selected.from + '>' + selected.to} onChange={(e) => choose(e.target.value)}>
          {Array.from(edges, ([key, e]) => (
            <option key={key} value={key}>
              {g.node(e.from).label} → {g.node(e.to).label} · {e.events.length}
            </option>
          ))}
        </select>
      </label>
      <b>
        {raw(asset, total)} {asset.asset.symbol} · observed across {selected.events.length}{' '}
        {selected.events.length === 1 ? 'movement' : 'movements'}
      </b>
      <small>
        From issuance ·{' '}
        {['LIFO', 'FIFO', 'Haircut']
          .map((m, i) => m + ' ' + raw(asset, selected.amounts[i]))
          .join(' / ')}{' '}
        {asset.asset.symbol}
      </small>
    </div>
  );
}

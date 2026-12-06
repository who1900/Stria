import { track } from './activity';
import { TokenIcon } from './TokenIcon';
import { contributions } from '../../../packages/core/reverse-amounts';
import { ChevronLeft, ChevronRight, Map as MapIcon, MessageSquare, Scan } from 'lucide-react';
import './graph-reading.css';
import { allowedOnMap, endpoints as eventAccounts } from './map-visibility';
import { standaloneActivity, TransactionActivity } from './TransactionActivity';
import { MapGlyph } from './MapGlyph';
import {
  isQuietRoute,
  movementAmount,
  movementTime,
  summarizeRoute,
  routeExecutionKeys,
} from './route-summary';
import { mapSignals, mapSignalPriority, type MapSignal } from '../../../packages/core/map-signals';
import { mapSignificance } from '../../../packages/core/map-significance';
import { PathAmounts } from './PathAmounts';
import { CompactSlot } from './CompactSlot';
import { createPortal, flushSync } from 'react-dom';
import { printBoard } from './print-board';
import { CanvasNoteNode, NoteForm, type NoteTools } from './BoardNote';
import { placeNote, noteColor, stripe } from './canvas-notes';
import type { CanvasNote, ViewSettings } from '../../../packages/core/types';
import { swapAccounts, swapLegs } from './swap-legs';
import { poolMap, venueName } from './market-map';
import { usdValue } from '../../../packages/core/valuation';
import { assetTotals, screenEvents } from '../../../packages/core/flow-analysis';
import {
  addressWarnings,
  warningStatus,
  type AddressWarning,
} from '../../../packages/core/address-warnings';
import {
  accountLabel,
  transactionServices,
  labelRole,
  bridgeDestination,
} from '../../../packages/core/entities';
import {
  incidentAddress,
  incidentAllocations,
  modelResult,
} from '../../../packages/core/incidents';
import {
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  type MouseEvent as ReactMouseEvent,
  type CSSProperties,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  Controls,
  ControlButton,
  Handle,
  Position,
  BaseEdge,
  MarkerType,
  getBezierPath,
  EdgeLabelRenderer,
  useReactFlow,
  useViewport,
  type Viewport,
  useNodesInitialized,
  useViewportStore,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
} from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import { ArrowUpRight, Repeat2, Landmark, Route, Waypoints, Code2, Coins } from 'lucide-react';
import { calculate } from '../../../packages/core/trace';
import { resolveConnectionPath } from '../../../packages/core/path-attribution';
import {
  formatAmount,
  short,
  ordered,
  type Snapshot,
  type Event,
  type Action,
} from '../../../packages/core/types';

// A stable, mirrored mark helps distinguish addresses at a glance.
const AccountMark = memo(({ address }: { address: string }) => {
  let hash = 2166136261;
  for (const char of address) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (
    <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true">
      {Array.from({ length: 25 }, (_, i) => {
        const x = i % 5,
          y = Math.floor(i / 5);
        return (hash >>> (3 * y + Math.min(x, 4 - x))) & 1 || i === 12 ? (
          <rect key={i} x={x * 4} y={y * 4} width="3.3" height="3.3" rx=".9" fill="currentColor" />
        ) : null;
      })}
    </svg>
  );
});
const entityTones: Record<string, string> = {
  'Exchange account': 'cex',
  'Exchange wallet': 'cex',
  'Instant exchange wallet': 'cex',
  'Bridge account': 'bridge',
  'Exchange pool account': 'dex',
  'Exchange program': 'dex',
  'DeFi account': 'dex',
  'Published fee payer': 'payment',
  'Listed x402 payee': 'payment',
  'Payment service': 'payment',
  'NFT marketplace': 'nft',
  'NFT infrastructure': 'nft',
  Staking: 'staking',
  Governance: 'governance',
  'Token mint': 'token',
  Infrastructure: 'program',
  Application: 'program',
  'Historical security advisory': 'wallet',
};
const WalletNode = memo(({ data }: NodeProps) => {
  const d = data as any;
  return (
    <div
      data-entity={d.tone ?? d.signalKind}
      data-map-signal={d.signalKind}
      style={
        d.signalKind
          ? ({ '--entity-tone': 'var(--map-' + d.signalKind + ')' } as CSSProperties)
          : undefined
      }
      className={`wallet-node ${d.active ? 'is-active' : ''} ${d.origin ? 'is-origin' : ''} ${d.action ? 'protocol-node' : ''}`}
    >
      <div className="station">
        <Handle id="in" type="target" position={Position.Left} />
        <Handle id="out" type="source" position={Position.Right} />
        <Handle id="back-out" type="source" position={Position.Left} />
        <Handle id="back-in" type="target" position={Position.Right} />
        <Handle id="return-in" type="target" position={Position.Top} />
        <Handle id="return-out" type="source" position={Position.Top} />
        {d.signalKind ? (
          <MapGlyph kind={d.signalKind} size={21} />
        ) : d.actionKind === 'bridge' || d.category === 'bridge' ? (
          <Waypoints size={21} />
        ) : d.action || d.tone === 'dex' ? (
          <Repeat2 size={21} />
        ) : d.category === 'cex' ? (
          <Landmark size={21} />
        ) : d.category === 'program' ? (
          <Code2 size={20} />
        ) : d.category === 'tip' ? (
          <Coins size={20} />
        ) : (
          <AccountMark address={d.address} />
        )}
        {!d.readonly && !d.action && !d.address.startsWith('system:') && (
          <button
            title="Follow outflows"
            aria-label={`Follow outflows from ${d.label}`}
            className="node-expand nodrag"
            onClick={(e) => {
              e.stopPropagation();
              d.expand(d.address);
            }}
          >
            <ArrowUpRight size={12} />
          </button>
        )}
      </div>
      <strong className="station-name" title={d.address}>
        {d.label}
      </strong>
      {(d.incident || d.warnings?.length || d.category === 'investigation') &&
        d.label !== short(d.address) &&
        !d.action && <small>{short(d.address)}</small>}
      {d.internalSteps?.map((step: { id: string; label: string; amount: string }) => (
        <span className="internal-movement" key={step.id}>
          <small className="found-path-step">{step.label}</small>
          <small>{step.amount}</small>
        </span>
      ))}
      {d.entityRole && <small className="entity-role">{d.entityRole}</small>}
      {d.amount && (
        <span className="station-balance" title="Attributed balance">
          {d.amount} {d.symbol}
        </span>
      )}
      {(d.warnings as AddressWarning[]).slice(0, 1).map((w) => (
        <small key={w.source} className={'address-warning risk-' + w.status} title={w.title}>
          ⚠ {warningStatus[w.status]} · {w.publisher}
          {d.warnings.length > 1 ? ' +' + (d.warnings.length - 1) : ''}
        </small>
      ))}
      {d.incident && (
        <small className="incident-label" title={d.incident.role}>
          Incident address · {d.incident.publisher}
        </small>
      )}
      {d.uncertain && <small className="station-warning">Attribution uncertain</small>}
      {d.origin && <small>Origin</small>}
      {d.action && <small>{d.instruction}</small>}
      {d.group && <small title={d.group.reasons.join('\n')}>Possible coordination</small>}
      {d.branchInfo && (
        <div className="reader-more nodrag nopan">
          {d.branchInfo.hidden > 0 && (
            <button
              aria-label={`Show more mapped links at ${d.label} (${d.branchInfo.hidden} hidden)`}
              title={'Other links on this map · ' + d.branchInfo.coverage}
              onClick={(e) => {
                e.stopPropagation();
                d.branchInfo.more();
              }}
            >
              +{d.branchInfo.hidden} links
            </button>
          )}
          {d.branchInfo.expanded && (
            <button
              aria-label={'Fold side links at ' + d.label}
              onClick={(e) => {
                e.stopPropagation();
                d.branchInfo.fold();
              }}
            >
              −
            </button>
          )}
          {d.branchInfo.expanded && <small>{d.branchInfo.coverage}</small>}
        </div>
      )}
    </div>
  );
});
function TraceEdge(props: EdgeProps) {
  const d = props.data as any;
  const [hover, setHover] = useState(false);
  const { sourceX: sx, sourceY: sy, targetX: tx, targetY: ty } = props;
  let [path, lx, ly] = getBezierPath(props);
  if (props.sourcePosition === Position.Top) {
    const top = Math.min(sy, ty) - Math.min(150, 48 + Math.abs(sx - tx) * 0.17);
    path = `M ${sx} ${sy} C ${sx} ${top} ${tx} ${top} ${tx} ${ty}`;
    lx = (sx + tx) / 2;
    ly = (sy + ty) / 8 + top * 0.75;
  }
  // Place dense-route labels near their peer, on the original horizontal Bézier.
  if (d.labelSide && props.sourcePosition === Position.Right && tx > sx) {
    const t = d.labelSide === 'target' ? 0.79 : 0.21,
      u = 1 - t;
    const midX = (sx + tx) / 2;
    lx = u ** 3 * sx + 3 * u * t * midX + t ** 3 * tx;
    ly = u * u * (1 + 2 * t) * sy + t * t * (3 - 2 * t) * ty;
  }
  if (d.shelf) {
    const { outbound, column, side } = d.shelf;
    const hx = outbound ? sx : tx,
      hy = outbound ? sy : ty;
    const px = outbound ? tx : sx,
      py = outbound ? ty : sy;
    const lane = d.reverse ? py + 58 + column * 12 : py - 32 - column * 17;
    const elbow = px - side * (d.reverse ? 68 : 30);
    const bend = hx + side * (76 + column * 16);
    // The return runs below the address and approaches its side, clear of the name.
    const terminal = d.reverse
      ? `C ${elbow + side * 32} ${lane} ${px - side * 34} ${py} ${px} ${py}`
      : `Q ${px} ${lane} ${px} ${py}`;
    const departure = d.reverse
      ? `C ${px - side * 34} ${py} ${elbow + side * 32} ${lane} ${elbow} ${lane}`
      : `Q ${px} ${lane} ${elbow} ${lane}`;
    path = outbound
      ? `M ${hx} ${hy} C ${bend} ${hy} ${bend} ${lane} ${hx + side * 153} ${lane} H ${elbow} ${terminal}`
      : `M ${px} ${py} ${departure} H ${hx + side * 153} C ${bend} ${lane} ${bend} ${hy} ${hx} ${hy}`;
    lx = px - side * (d.reverse ? 76 : 52);
    ly = lane;
  }
  const below = d.shelf && d.reverse;
  const progress = d.progress * d.progress * (3 - 2 * d.progress);
  const summary: ReturnType<typeof summarizeRoute> = d.summary;
  const signal: MapSignal | undefined = d.signal;
  const mixed = !d.active && !signal && summary.kinds.length > 0;
  const callout = [
    d.count > 1 ? summary.count + ' · ' + summary.amounts.join(' · ') : movementAmount(d.event),
    signal?.label,
    d.largeReason,
    d.returnReason,
    d.noteReason,
  ]
    .filter(Boolean)
    .join('\n');
  const mark = d.noteReason
    ? 'noted'
    : d.largeReason || d.largestMark
      ? 'large'
      : d.returnReason
        ? 'return'
        : undefined;
  return (
    <>
      {(d.largest || d.chain) && (
        <path
          className={d.largest ? 'largest-origin' : 'largest-chain'}
          d={path}
          fill="none"
          stroke="var(--largest-flow)"
          strokeWidth={d.active ? 7 : d.color ? 5.4 : d.largest ? 3.8 : 2.8}
          strokeDasharray={!d.largest && d.chainUncertain ? '5 5' : undefined}
          pointerEvents="none"
        >
          <title>{d.largest ? 'Largest transfer' : 'Estimated onward flow'}</title>
        </path>
      )}
      <g
        onContextMenu={d.openMenu}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        <title>{callout}</title>
        <BaseEdge
          id={props.id}
          markerStart={props.markerStart}
          markerEnd={props.markerEnd}
          path={path}
          interactionWidth={18}
          style={{
            stroke: d.active
              ? 'var(--line-active)'
              : (d.color ?? (d.largest || d.chain ? 'transparent' : 'var(--line)')),
            strokeWidth: d.active ? 2.6 : d.largeReason ? 3.3 : d.color ? 2.25 : 1.6,
            opacity: d.active ? 0.44 : d.future ? 0.48 : d.color ? 0.94 : 0.76,
            strokeDasharray: d.uncertain ? '4 5' : undefined,
          }}
        />
      </g>
      {d.active && progress > 0 && (
        <path
          className="route-reveal"
          d={path}
          pathLength={1}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeDasharray={d.uncertain ? undefined : `${progress} 1`}
          style={d.uncertain ? { strokeDasharray: '0.012 0.012', opacity: progress } : undefined}
          pointerEvents="none"
        />
      )}
      {(!d.quiet || hover || d.amounts?.length > 0) && (
        <EdgeLabelRenderer>
          <button
            data-route-label={props.id}
            data-map-signal={signal?.kind}
            data-matching={summary.identical || undefined}
            data-label-priority={
              d.amounts?.length
                ? 8
                : d.active
                  ? 7
                  : d.pathStep
                    ? 6
                    : d.largest
                      ? 5
                      : signal?.kind === 'risk'
                        ? 4.8
                        : mark
                          ? 4
                          : signal || mixed
                            ? 3
                            : summary.identical
                              ? 2
                              : 1
            }
            className={`edge-label nodrag nopan ${d.labelSide ? 'lane-label' : ''} ${d.active ? 'active' : ''}`}
            style={{
              transformOrigin: below ? 'center top' : 'center bottom',
              transform: `translate(-50%,${below ? '0' : '-100%'}) translate(${lx}px,${ly + (below ? 3 : -6)}px) scale(var(--edge-caption-scale, 1))`,
            }}
            title={
              callout +
              (d.count === 1 && d.event.asset.mint !== 'SOL' ? '\n' + d.event.asset.mint : '')
            }
            onContextMenu={d.openMenu}
            onClick={() => d.inspect()}
          >
            {d.pathStep && (
              <small className="found-path-step">
                Path {d.pathStep}/{d.pathLength}
              </small>
            )}
            {mark && (
              <span
                className="route-mark"
                data-map-mark={mark}
                title={d.noteReason || d.largeReason || d.returnReason || 'Largest transfer'}
              >
                <MapGlyph kind={mark} />
              </span>
            )}
            {(d.active || d.pathStep || summary.amounts.length === 1) && (
              <TokenIcon
                event={d.event}
                group={d.count > 1 && !d.active && !d.pathStep}
                time={d.count === 1 || d.active || d.pathStep ? d.event.time : null}
                asset={d.event.asset}
                size={14}
              />
            )}
            {(d.active || d.pathStep) && d.event.kind === 'transfer' ? (
              <>
                <b>
                  {formatAmount(d.event.amount, d.event.asset.decimals, d.event.asset.decimals)}{' '}
                  {d.event.asset.symbol}
                </b>
                {d.services?.feePayer && <small>Network fee paid by {d.services.feePayer}</small>}
                {!signal && !d.swapLeg && !!d.services?.programs.length && (
                  <small title={d.services.programs.join(', ')}>
                    Tx program · {d.services.programs[0]}
                    {d.services.programs.length > 1 ? ' +' + (d.services.programs.length - 1) : ''}
                  </small>
                )}
              </>
            ) : d.active || d.count === 1 ? (
              d.label
            ) : (
              summary.total
            )}
            {d.count > 1 && (
              <span className="route-count" title={summary.count}>
                {summary.identical ? (
                  <>
                    <MapGlyph kind="repeat" size={12} />×{d.count}
                  </>
                ) : (
                  d.count + ' moves'
                )}
              </span>
            )}
            {signal ? (
              <span
                className="route-category"
                style={{ color: 'var(--map-' + signal.kind + ')' }}
                title={signal.detail}
              >
                <MapGlyph kind={signal.kind} size={12} />
                {signal.label}
                {d.secondary && (
                  <span
                    aria-label={d.secondary.label}
                    role="img"
                    title={d.secondary.label}
                    style={{ color: 'var(--map-' + d.secondary.kind + ')' }}
                  >
                    <MapGlyph kind={d.secondary.kind} size={12} />
                  </span>
                )}
              </span>
            ) : mixed ? (
              <span
                className="route-category"
                title={summary.kinds.map((v) => v.label).join(' · ')}
              >
                <MapGlyph kind="mixed" size={12} />
                Mixed activity
              </span>
            ) : null}
            {d.amounts?.slice(0, 2).map((line: string, i: number) => (
              <span
                key={i}
                className="source-share"
                title={
                  line +
                  ' · Estimated contribution to target. Open Contributions for the full path.'
                }
                style={{ display: 'block', color: 'var(--text)', lineHeight: 1.35, fontSize: 12 }}
              >
                {line.replace('LIFO ', 'L ').replace('FIFO ', 'F ').replace('Haircut ', 'H ')}
              </span>
            ))}
            {d.amounts?.length > 2 && (
              <span style={{ display: 'block' }}>+{d.amounts.length - 2} in Contributions</span>
            )}
            {(d.assetWarnings as AddressWarning[]).map((w) => (
              <small key={w.source} className={'address-warning risk-' + w.status}>
                Asset · {warningStatus[w.status]} · {w.publisher}
              </small>
            ))}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const nodeTypes = { wallet: WalletNode, note: CanvasNoteNode };
const edgeTypes = { trace: TraceEdge };

// Work in screen coordinates: a world-space gap can disappear when the user zooms out.
// A hidden caption keeps its edge and its hit target on the canvas.
function ReadableCaptions() {
  const marker = useRef<HTMLSpanElement>(null);
  const { x, y, zoom } = useViewport();
  useLayoutEffect(() => {
    const graph = marker.current?.closest<HTMLElement>('.react-flow');
    if (!graph) return;
    let frame = 0;
    const layout = () => {
      const area = graph.getBoundingClientRect();
      graph.style.setProperty('--edge-caption-scale', String(Math.max(1, 1 / zoom)));
      graph.style.setProperty(
        '--station-overview-scale',
        String(Math.max(1, Math.min(6, 0.14 / zoom))),
      );
      graph.dataset.distant = String(zoom < 0.68);
      const inside = (r: DOMRect) =>
        r.right > area.left && r.left < area.right && r.bottom > area.top && r.top < area.bottom;
      const occupied = new Map<string, DOMRect[]>();
      const slots = (r: DOMRect) => {
        const keys: string[] = [];
        for (let x = Math.floor((r.left - 3) / 64); x <= Math.floor((r.right + 3) / 64); x++)
          for (let y = Math.floor((r.top - 2) / 64); y <= Math.floor((r.bottom + 2) / 64); y++)
            keys.push(x + ',' + y);
        return keys;
      };
      const add = (r: DOMRect) => {
        for (const key of slots(r)) {
          const bucket = occupied.get(key);
          if (bucket) bucket.push(r);
          else occupied.set(key, [r]);
        }
      };
      const touches = (a: DOMRect, b: DOMRect) =>
        a.left < b.right + 3 &&
        a.right + 3 > b.left &&
        a.top < b.bottom + 2 &&
        a.bottom + 2 > b.top;
      const distant = zoom < 0.68;
      const fixed = distant
        ? '.station,.paper-note,.reader-more'
        : '.station,.station-name,.paper-note,.reader-more';
      for (const el of graph.querySelectorAll(fixed)) {
        const box = el.getBoundingClientRect();
        if (box.width && box.height && inside(box) && getComputedStyle(el).visibility !== 'hidden')
          add(box);
      }
      const labels = [
        ...graph.querySelectorAll<HTMLElement>(
          distant ? '[data-route-label],.wallet-node > .station-name' : '[data-route-label]',
        ),
      ].sort(
        (a, b) => Number(b.dataset.labelPriority ?? 3.5) - Number(a.dataset.labelPriority ?? 3.5),
      );
      const blocked = (box: DOMRect) =>
        !inside(box) || slots(box).some((key) => occupied.get(key)?.some((r) => touches(r, box)));
      for (const el of labels) {
        el.style.translate = '';
        let box = el.getBoundingClientRect();
        // Keep amounts close to the edge when a wallet occupies the nominal label position.
        if (distant && el.hasAttribute('data-route-label') && inside(box) && blocked(box)) {
          for (const [dx, dy] of [
            [0, -14],
            [0, 14],
            [16, -12],
            [-16, -12],
            [16, 12],
            [-16, 12],
            [0, -26],
            [0, 26],
            [20, -24],
            [-20, -24],
            [20, 24],
            [-20, 24],
          ]) {
            const candidate = new DOMRect(box.x + dx, box.y + dy, box.width, box.height);
            if (blocked(candidate)) continue;
            el.style.translate = dx / zoom + 'px ' + dy / zoom + 'px';
            box = candidate;
            break;
          }
        }
        const hide = blocked(box);
        if (hide) el.dataset.crowded = 'true';
        else {
          delete el.dataset.crowded;
          add(box);
        }
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    };
    layout();
    const updates = new MutationObserver(schedule);
    updates.observe(graph, { childList: true, characterData: true, subtree: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(graph);
    return () => {
      cancelAnimationFrame(frame);
      updates.disconnect();
      resize.disconnect();
      delete graph.dataset.distant;
      graph.style.removeProperty('--edge-caption-scale');
      graph.style.removeProperty('--station-overview-scale');
      for (const el of graph.querySelectorAll<HTMLElement>('[data-crowded]'))
        delete el.dataset.crowded;
    };
  }, [x, y, zoom]);
  return <span hidden ref={marker} />;
}
export function allGraphEvents(s: Snapshot) {
  const pinned = new Set(s.view.pinnedEvents);
  return ordered(s.transactions)
    .flatMap((t) => t.events)
    .filter(
      (e) =>
        (s.view.showFees && e.kind === 'fee') ||
        ((e.kind === 'close' || e.kind === 'rent') && pinned.has(e.id)) ||
        ['transfer', 'tip', 'mint', 'burn', 'wrap', 'unwrap'].includes(e.kind),
    );
}
const replayEvents = new WeakMap<Snapshot, Event[]>();
export function fullResult(s: Snapshot) {
  return modelResult(s, s.model);
}
export function walletTransfers(s: Snapshot, includeNetworkFees = false) {
  const address = s.view.walletAddress;
  if (!address) return [];
  return ordered(s.transactions).flatMap((tx) =>
    tx.events.filter((e) => {
      if (e.kind === 'fee') return includeNetworkFees && e.path === 'fee' && e.source === address;
      return (
        !tx.failed &&
        (e.kind === 'transfer' || (e.kind === 'tip' && !s.view.hideTips)) &&
        [e.source, e.target, e.sourceOwner, e.targetOwner].includes(address) &&
        (e.sourceOwner ?? e.source) !== (e.targetOwner ?? e.target)
      );
    }),
  );
}
export function contextEvents(s: Snapshot) {
  let walletContext: Set<string> | undefined;
  if (s.view.walletAddress) {
    const minimum = s.view.minimumUsd ?? 0;
    const transfers = walletTransfers(s, s.view.showFees).filter((e) => {
      if (!minimum || e.kind === 'fee') return true;
      const value = usdValue(s, e);
      return value === null ? s.view.showUnpriced : value >= minimum;
    });
    if (!s.rootEventId) return transfers;
    walletContext = new Set(transfers.map((e) => e.id));
  }
  let events = allGraphEvents(s);
  if (s.rootEventId && !s.view.showContext) {
    const retained = new Set(s.view.contextEventIds);
    const { allocations } = fullResult(s);
    events = events.filter(
      (e) =>
        retained.has(e.id) ||
        walletContext?.has(e.id) ||
        e.id === s.rootEventId ||
        (e.kind === 'fee' && s.view.showFees) ||
        (e.kind !== 'tip' && BigInt(allocations[e.id]?.amount ?? '0') > 0n) ||
        incidentAllocations(s, e)?.some((v) => BigInt(v.allocation!.amount) > 0n),
    );
  }
  return events;
}
function TransferPointer({ route }: { route: string }) {
  const viewport = useViewport();
  const ref = useRef<SVGSVGElement>(null);
  const [line, setLine] = useState('');
  useLayoutEffect(() => {
    const svg = ref.current,
      canvas = svg?.parentElement;
    const tag = canvas?.querySelector<HTMLElement>(
      '[data-route-label="' + CSS.escape(route) + '"]',
    );
    const card = canvas?.querySelector('.transfer-callout');
    if (!svg || !tag || !card) {
      setLine('');
      return;
    }
    const measure = () => {
      const frame = svg.getBoundingClientRect(),
        a = tag.getBoundingClientRect(),
        b = card.getBoundingClientRect();
      const x = a.left + a.width / 2 - frame.left,
        y = a.bottom - frame.top,
        rx = b.left - frame.left,
        ry = b.top + 22 - frame.top;
      setLine('M ' + x + ' ' + y + ' Q ' + rx + ' ' + y + ' ' + rx + ' ' + ry);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [route, viewport.x, viewport.y, viewport.zoom]);
  return (
    <svg className="transfer-pointer" ref={ref} aria-hidden="true">
      <path d={line} />
    </svg>
  );
}
export function eventList(s: Snapshot) {
  const cached = replayEvents.get(s);
  if (cached) return cached;
  const ids = new Set(s.view.focusEvents);
  for (const id of evidencePathIds(s)) ids.add(id);
  let filtered: Event[];
  if (ids.size) {
    const all = allGraphEvents(s);
    if (s.view.showFocusContext) {
      const extras = screenEvents(all, s.view).visible;
      for (const e of extras) ids.add(e.id);
    }
    filtered = all.filter((e) => ids.has(e.id));
  } else filtered = screenEvents(contextEvents(s), s.view).visible;
  if (s.view.marketEvents?.length || s.view.pinnedEvents?.length) {
    const included = new Set([
      ...(s.view.marketEvents ?? []),
      ...(s.view.pinnedEvents ?? []),
      ...filtered.map((e) => e.id),
    ]);
    filtered = allGraphEvents(s).filter((e) => included.has(e.id));
  }
  const events =
    s.view.hidden.length || s.view.hiddenTransactions?.length
      ? filtered.filter(allowedOnMap(s.view))
      : filtered;
  replayEvents.set(s, events);
  return events;
}
function evidencePathIds(s: Snapshot) {
  const ids = s.view.connectionPath;
  return ids?.length ? (resolveConnectionPath(s, ids)?.map((e) => e.id) ?? ids) : [];
}
function largestTransfer(snapshot: Snapshot, transfers: Event[]) {
  if (!transfers.length) return null;
  const sameAsset = transfers.every((e) => e.asset.id === transfers[0].asset.id);
  let root: Event | undefined;
  let value = -Infinity,
    unpriced = 0;
  for (const e of transfers) {
    const usd = usdValue(snapshot, e);
    if (usd === null || !Number.isFinite(usd)) unpriced++;
    if (
      sameAsset
        ? !root || BigInt(e.amount) > BigInt(root.amount)
        : usd !== null && Number.isFinite(usd) && usd > value
    ) {
      root = e;
      value = usd ?? -Infinity;
    }
  }
  if (!root) return null;
  const allocations = calculate({
    ...snapshot,
    rootEventId: root.id,
    rootAmount: root.amount,
  }).allocations;
  const pool = snapshot.transactions
    .find((t) => t.signature === root.signature)
    ?.actions.find((a) => a.poolSwap?.input === root.id || a.poolSwap?.output === root.id);
  return { root, allocations, value, sameAsset, unpriced, pool };
}
function Canvas({
  compactTools,
  compactDetail,
  compactDock,
  snapshot,
  step,
  progress,
  onSelect,
  onNavigate,
  reverseFit,
  revealMovement,
  onPreviewMovement,
  onExpand,
  onPosition,
  onHideTransaction,
  onHideAccount,
  inspected,
  editing = false,
  change,
  findLinks,
  openNotes,
  noteTools,
  undo,
  readonly,
  follow,
  onManual,
}: {
  compactTools?: HTMLElement | null;
  compactDetail?: HTMLElement | null;
  compactDock?: HTMLElement | null;
  editing?: boolean;
  change?: (patch: Partial<ViewSettings>) => void;
  findLinks?: (addresses: string[]) => void;
  openNotes?: () => void;
  noteTools?: Ref<NoteTools>;
  undo?: () => void;
  snapshot: Snapshot;
  step: number;
  progress: number;
  onSelect: (id: string) => void;
  onNavigate?: (index: number) => void;
  reverseFit?: number;
  revealMovement?: { id: string };
  onPreviewMovement?: (event: Event | null) => void;
  onExpand: (address: string) => void;
  onHideTransaction?: (signature: string) => void;
  onHideAccount?: (address: string) => void;
  inspected?: string;
  onPosition: (id: string, x: number, y: number) => void;
  readonly: boolean;
  follow: boolean;
  onManual: () => void;
}) {
  const [inside, enter] = useState(''),
    [picks, pick] = useState<string[]>([]),
    [selectedRoute, chooseRoute] = useState<{
      eventId: string;
      source: string;
      target: string;
    } | null>(null),
    [note, setNote] = useState<CanvasNote | null>(null),
    [groupName, nameGroup] = useState(''),
    [nodeMenu, setNodeMenu] = useState('');
  const groups = snapshot.view.manualGroups ?? [],
    notes = snapshot.view.canvasNotes ?? [];
  const openGroup = groups.find((g) => g.id === inside);
  const [locateNote, setLocateNote] = useState<CanvasNote | null>(null);
  const showNote = (n: CanvasNote) => {
    onManual();
    if (compact) onSelect('');
    chooseRoute(null);
    setNodeMenu('');
    setShowNotes(true);
    setLocateNote(n);
  };
  const updateNote = (n: CanvasNote) => {
    if (readonly || !change) return;
    const found = notes.some((old) => old.id === n.id);
    if (!found) track('note');
    change({
      canvasNotes: found ? notes.map((old) => (old.id === n.id ? n : old)) : [...notes, n],
    });
    setNote(null);
  };
  const coordinate = (x: number, y: number) => rf.screenToFlowPosition({ x, y });
  function newNote(anchor?: string, pos?: { x: number; y: number }): CanvasNote {
    const box = document.querySelector('.canvas-area .react-flow')!.getBoundingClientRect();
    const min = coordinate(box.left + 64, box.top + 52);
    const max = coordinate(box.right - 14, box.bottom - 55);
    const occupied = [
      ...notes,
      ...nodes.map((n) => ({
        ...n.position,
        width: n.measured?.width ?? 156,
        height: n.measured?.height ?? 95,
      })),
    ];
    const target = anchor && anchorPoint(anchor);
    return {
      id: 'note:' + crypto.randomUUID(),
      text: '',
      ...placeNote(
        { ...min, width: max.x - min.x, height: max.y - min.y },
        occupied,
        target ? { x: target.x + 30, y: target.y + 80 } : undefined,
      ),
      ...pos,
      kind: 'Observation',
      anchor,
    };
  }
  function composeNote(anchor?: string, pos?: { x: number; y: number }) {
    if (readonly || !change) return;
    setNote(newNote(anchor, pos));
    setNodeMenu('');
  }
  useImperativeHandle(noteTools, () => ({
    add: composeNote,
    show: showNote,
    place: (c) => {
      const n = {
        ...newNote(c.eventId ?? undefined),
        commentId: c.id,
        text: c.text,
        kind: c.kind ?? 'Observation',
      };
      updateNote(n);
      showNote(n);
    },
  }));
  const events = eventList(snapshot),
    active = events[Math.min(step, events.length - 1)];
  const signals = useMemo(() => mapSignals(snapshot), [snapshot]);
  const executionKeys = useMemo(
    () => routeExecutionKeys(snapshot.transactions),
    [snapshot.transactions],
  );
  const significance = useMemo(() => mapSignificance(snapshot, events), [snapshot, events]);
  const result = useMemo(() => calculate(snapshot, active?.id), [snapshot, active?.id]);
  const before = useMemo(
    () =>
      step > 0
        ? calculate(snapshot, events[step - 1]?.id)
        : { allocations: {}, balances: [], warnings: [] },
    [snapshot, events, step],
  );
  const rf = useReactFlow();
  const [focus, setFocus] = useState<{
    source: string;
    target: string;
    eventId: string;
    index: number;
  } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; events: Event[] } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    el.showPopover();
    const bounds = el.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(menu.x, innerWidth - bounds.width - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(menu.y, innerHeight - bounds.height - 4)) + 'px';
    el.querySelector('button')?.focus({ preventScroll: true });
    const dismiss = () => setMenu(null);
    window.addEventListener('resize', dismiss);
    return () => window.removeEventListener('resize', dismiss);
  }, [menu]);
  const originalView = useRef<Viewport | null>(null);
  const restoreView = useRef(false);
  const leaveFocus = () => {
    restoreView.current = true;
    setFocus(null);
    onSelect('');
  };
  const initialized = useNodesInitialized();
  const [drag, setDrag] = useState<Record<string, { x: number; y: number }>>({});
  // Controlled nodes must retain measurements across animation frames.
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const pathSteps = useMemo(
    () => new Map(evidencePathIds(snapshot).map((id, i) => [id, i + 1])),
    [snapshot.transactions, snapshot.view.connectionPath],
  );
  const [overview, setOverview] = useState(false);
  const [contextPage, setContextPage] = useState(0);
  const [printingFullMap, setPrintingFullMap] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [expansion, setExpansion] = useState<{ event: string; counts: Record<string, number> }>({
    event: '',
    counts: {},
  });
  const topology = useMemo(() => {
    const map = new Map<string, any>(),
      edges: Edge[] = [];
    const endpoints = new Map<string, { source: string; target: string }>();
    const owner = (e: Event, side: 'source' | 'target') =>
      snapshot.view.groupOwners
        ? ((side === 'source' ? e.sourceOwner : e.targetOwner) ?? e[side])
        : e[side];
    const collapsed = new Set<string>();
    const eventById = new Map(events.map((e, i) => [e.id, { event: e, index: i }]));
    const origin = snapshot.rootEventId ? eventById.get(snapshot.rootEventId)?.event : undefined;
    const observed = swapAccounts(snapshot.transactions);
    const poolLabels = new Map<string, string>();
    const poolSteps = new Map<string, Set<string>>();
    const tokenOwners = new Map<string, string>();
    const addressSignals = new Map<string, MapSignal>();
    for (const e of events) {
      for (const signal of signals.get(e.id) ?? []) {
        if (
          !signal.address ||
          ![e.source, e.sourceOwner, e.target, e.targetOwner].includes(signal.address)
        )
          continue;
        const old = addressSignals.get(signal.address);
        if (!old || mapSignalPriority[signal.kind] < mapSignalPriority[old.kind])
          addressSignals.set(signal.address, signal);
      }
    }
    const addNode = (address: string, action?: Action) => {
      if (map.has(address)) return;
      const manual = groups.find((g) => g.id === address);
      const label = accountLabel(snapshot, address);
      const evidence = observed.get(address)?.[0];
      const role = label && labelRole(label);
      const tone =
        (role && entityTones[role]) ??
        (action?.bridge
          ? 'bridge'
          : action?.swap || action?.poolSwap || (evidence && evidence.role !== 'Swap counterparty')
            ? 'dex'
            : label?.category);
      const endpointSignal = addressSignals.get(address);
      const knownSwapAccount =
        (evidence && evidence.role !== 'Swap counterparty') ||
        role === 'Exchange pool account' ||
        role === 'Exchange program';
      const knownRole =
        tone === 'bridge'
          ? 'bridge'
          : tone === 'cex'
            ? 'exchange'
            : tone === 'staking'
              ? 'staking'
              : knownSwapAccount
                ? 'swap'
                : undefined;
      const signalKind = action?.bridge
        ? 'bridge'
        : action?.swap || action?.poolSwap
          ? 'swap'
          : endpointSignal?.kind && endpointSignal.kind !== 'service'
            ? endpointSignal.kind
            : (knownRole ?? endpointSignal?.kind);
      map.set(address, {
        id: address,
        type: 'wallet',
        position: { x: 0, y: 0 },
        data: {
          address,
          label: manual
            ? manual.name
            : action
              ? venueName(action)
              : (label?.label ??
                (evidence && evidence.role !== 'Swap counterparty'
                  ? evidence.protocol
                  : undefined) ??
                (address === 'system:network-fee'
                  ? 'Network fees'
                  : address === 'system:mint'
                    ? 'Token mint'
                    : address === 'system:burn'
                      ? 'Token burn'
                      : short(address))),
          category: label?.category,
          tone,
          signalKind,
          entityRole: manual
            ? 'Author group · ' + manual.members.length + ' addresses'
            : address === snapshot.view.walletAddress
              ? 'Investigated wallet'
              : action?.bridge
                ? 'Solana → ' + bridgeDestination(action).name
                : action?.poolSwap
                  ? (poolLabels.get(action.id) ??
                    short(action.poolSwap.pool ?? action.poolSwap.settlement.address))
                  : action?.swap
                    ? 'Swap'
                    : evidence
                      ? (label || evidence.role === 'Swap counterparty'
                          ? evidence.protocol + ' · '
                          : '') +
                        evidence.role +
                        (!label && evidence.role !== 'Swap counterparty'
                          ? ' · ' + short(address)
                          : '')
                      : (tokenOwners.get(address) ??
                        role ??
                        (endpointSignal?.kind === 'multisig' ? 'Multisig' : endpointSignal?.label)),
          warnings: addressWarnings(address, snapshot.addressWarnings),
          incident: incidentAddress(address),
          action: !!action,
          actionKind: action?.kind,
          instruction: action?.bridge
            ? 'Destination receipt unverified'
            : action?.poolSwap
              ? undefined
              : action?.instruction,
          poolOutput: action?.poolSwap?.output,
          group: snapshot.view.showGroups
            ? snapshot.groups.find((g) => g.addresses.includes(address))
            : undefined,
          origin:
            !!action?.eventIds.includes(snapshot.rootEventId ?? '') ||
            origin?.target === address ||
            origin?.targetOwner === address,
          readonly: readonly || !!manual,
          expand: (address: string) => {
            if (focus) leaveFocus();
            onExpand(address);
          },
        },
      });
    };
    const legs = new Map(snapshot.transactions.flatMap((tx) => [...swapLegs(tx)]));
    const services = new Map(
      snapshot.transactions.map((tx) => [tx.signature, transactionServices(snapshot, tx)]),
    );
    const internalGroups = new Set<string>();
    const market = new Set(snapshot.view.marketEvents);
    const pinned = new Set([
      ...(snapshot.view.focusEvents ?? []),
      ...market,
      ...(snapshot.view.pinnedEvents ?? []),
      ...pathSteps.keys(),
    ]);
    const addEdge = (e: Event, source: string, target: string, label?: string) => {
      if (openGroup) {
        if (!openGroup.members.includes(source) || !openGroup.members.includes(target)) return;
      } else {
        source = groups.find((g) => g.members.includes(source))?.id ?? source;
        target = groups.find((g) => g.members.includes(target))?.id ?? target;
      }
      // Owner grouping can fold both token accounts into one wallet. A requested
      // movement still needs a target for the camera and a visible amount.
      const internal = source === target && (pathSteps.has(e.id) || revealMovement?.id === e.id);
      if (source !== target || internal || groups.some((g) => g.id === source))
        endpoints.set(e.id, { source, target });
      if (internal) {
        addNode(source);
        const data = map.get(source).data;
        const prefix = pathSteps.has(e.id)
          ? 'Path ' + pathSteps.get(e.id) + '/' + pathSteps.size + ' · '
          : '';
        const label =
          prefix +
          (groups.some((g) => g.id === source) ? 'inside group' : e.kind + ' within account');
        data.internalSteps = [
          ...(data.internalSteps ?? []),
          {
            id: e.id,
            label,
            amount:
              formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol,
          },
        ];
        internalGroups.add(source);
      }
      if (source === target && groups.some((g) => g.id === source)) {
        addNode(source);
        internalGroups.add(source);
      }
      if (source === target) return;
      addNode(source);
      addNode(target);
      const idx = eventById.get(e.id)!.index;
      edges.push({
        id: e.id + ':' + target,
        type: 'trace',
        source,
        target,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: 'var(--muted)',
        },
        data: {
          event: e,
          services: services.get(e.signature),
          swapLeg: legs.get(e.id),
          assetWarnings: addressWarnings(e.asset.mint, snapshot.addressWarnings),
          label:
            label ??
            `${formatAmount(e.amount, e.asset.decimals, e.asset.decimals)} ${e.asset.symbol}`,
          index: idx,
        },
      });
    };
    if (openGroup)
      for (const member of openGroup.members)
        if (!snapshot.view.hidden.includes(member)) addNode(member);
    if ((snapshot.view.collapseSwaps || market.size) && !openGroup) {
      const inspected = snapshot.coverage.some((c) => c.afterOutput);
      const visible = new Set(eventById.keys());
      for (const tx of snapshot.transactions) {
        const expanded = market.size > 0 && tx.events.some((e) => market.has(e.id));
        if (!snapshot.view.collapseSwaps && !expanded) continue;
        const detail =
          expanded ||
          snapshot.transactions.length === 1 ||
          (inspected && tx.events.some((e) => pinned.has(e.id)));
        const pools = detail && poolMap(tx, visible);
        if (pools && (pools.hasHints || pools.legs.length > 1 || !pools.legs[0].action.swap)) {
          const steps = new Set(
            pools.legs.flatMap((l) => [
              l.input.id,
              l.output.id,
              ...l.onward.map((m) => m.event.id),
              ...l.receipts.map((e) => e.id),
            ]),
          );
          poolSteps.set(tx.signature, steps);
          for (const b of tx.balances)
            if (b.owner && b.owner !== b.account)
              tokenOwners.set(b.account, b.asset.symbol + ' · owner ' + short(b.owner));
          for (const leg of pools.legs) {
            poolLabels.set(leg.action.id, pools.labels.get(leg.action.id)!);
            addNode(leg.action.id, leg.action);
            legs.set(leg.input.id, { action: leg.action, side: 'input' });
            legs.set(leg.output.id, { action: leg.action, side: 'output' });
          }
          for (const e of tx.events) {
            if (!visible.has(e.id)) continue;
            collapsed.add(e.id);
            addEdge(
              e,
              pools.side(e, 'source', owner(e, 'source')),
              pools.side(e, 'target', owner(e, 'target')),
            );
          }
          continue;
        }
        for (const a of tx.actions.filter((a) => a.swap)) {
          const swap = a.swap!;
          if (
            !swap.input.some((id) => visible.has(id)) ||
            !swap.output.some((id) => visible.has(id))
          )
            continue;
          addNode(a.id, a);
          // Only consume the edges drawn below. The same instruction may
          // include separate payments, refunds and nested calls.
          for (const id of [...swap.input, ...swap.output]) collapsed.add(id);
          for (const id of swap.input) {
            const e = eventById.get(id)?.event;
            if (e) addEdge(e, owner(e, 'source'), a.id);
          }
          for (const id of swap.output) {
            const e = eventById.get(id)?.event;
            if (e) addEdge(e, a.id, owner(e, 'target'));
          }
        }
      }
    }
    const visibleTransactions = new Set(events.map((e) => e.signature));
    const isolatedBridges = new Set<string>();
    for (const a of snapshot.transactions
      .filter((t) => !t.failed)
      .flatMap((t) => t.actions)
      .filter((a) => a.bridge)) {
      const legs = events.filter(
        (e) =>
          e.actionId === a.id &&
          signals.get(e.id)?.some((signal) => signal.role === 'bridge-source'),
      );
      if (!legs.length) {
        if (
          !(snapshot.view.walletAddress && !snapshot.rootEventId) &&
          visibleTransactions.has(a.signature) &&
          !snapshot.view.hidden.includes(a.id) &&
          !snapshot.view.asset &&
          Number(snapshot.view.dust) === 0
        ) {
          addNode(a.id, a);
          isolatedBridges.add(a.id);
        }
        continue;
      }
      addNode(a.id, a);
      for (const e of legs) {
        collapsed.add(e.id);
        addEdge(e, owner(e, 'source'), a.id);
      }
    }
    for (const e of events)
      if (!collapsed.has(e.id)) addEdge(e, owner(e, 'source'), owner(e, 'target'));
    const routes = new Map<string, Edge[]>();
    for (const edge of edges) {
      const key = edge.source + '>' + edge.target;
      const group = routes.get(key);
      if (group) group.push(edge);
      else routes.set(key, [edge]);
    }
    if (focus) {
      for (const [key, group] of routes) {
        const { source, target } = group[0];
        const selected = source === focus.source && target === focus.target;
        const continuation =
          source === focus.target && group.some((e) => Number(e.data?.index) >= focus.index);
        if (!selected && !continuation) routes.delete(key);
        else if (!selected)
          routes.set(
            key,
            group.filter((e) => Number(e.data?.index) >= focus.index),
          );
      }
      isolatedBridges.clear();
    }
    return { map, edges, routes, endpoints, isolatedBridges, internalGroups, poolSteps };
  }, [
    focus,
    signals,
    snapshot.transactions,
    snapshot.labels,
    snapshot.addressWarnings,
    snapshot.groups,
    snapshot.rootEventId,
    snapshot.view,
    revealMovement?.id,
    inside,
    events,
    readonly,
    onExpand,
  ]);
  const navigable = useMemo(() => {
    const indices = new Map(
      events.flatMap((e, i) => (topology.endpoints.has(e.id) ? [[e.id, i] as const] : [])),
    );
    return {
      path: [...pathSteps.keys()].flatMap((id) => (indices.has(id) ? [indices.get(id)!] : [])),
      all: [...indices.values()],
    };
  }, [events, pathSteps, topology]);
  const hasReader = Boolean(
    onNavigate &&
    !editing &&
    !focus &&
    !openGroup &&
    navigable.all.length &&
    (pathSteps.size || topology.routes.size > 14),
  );
  const reading = hasReader && !overview;
  const inPath = navigable.path.includes(step);
  const marketSteps = !inPath && active ? topology.poolSteps.get(active.signature) : undefined;
  const pageSize = 160;
  const pageKeys = useMemo(() => {
    if (
      !onNavigate ||
      topology.routes.size <= 800 ||
      (!overview && !editing) ||
      focus ||
      openGroup ||
      printingFullMap
    )
      return;
    return [...topology.routes.entries()]
      .map(([key, routes]) => ({
        key,
        first: routes.reduce(
          (earliest, route) => Math.min(earliest, Number(route.data?.index)),
          Infinity,
        ),
      }))
      .sort((a, b) => a.first - b.first)
      .map((route) => route.key);
  }, [!!onNavigate, topology.routes, overview, editing, focus, openGroup, printingFullMap]);
  const pageCount = pageKeys ? Math.ceil(pageKeys.length / pageSize) : 1;
  const page = Math.min(contextPage, pageCount - 1);
  const compact = compactDock !== undefined;
  const sequence = inPath ? navigable.path : navigable.all;
  const cursor = Math.max(0, sequence.indexOf(step));
  const lastPath = useRef(snapshot.view.connectionPath?.join('|') ?? '');
  const initialPath = useRef(true);
  useEffect(() => {
    const signature = snapshot.view.connectionPath?.join('|') ?? '';
    if (!initialPath.current && lastPath.current === signature) return;
    initialPath.current = false;
    lastPath.current = signature;
    if (hasReader && navigable.path.length && !inPath && revealMovement?.id !== active?.id)
      onNavigate?.(navigable.path.at(-1)!);
  }, [
    snapshot.view.connectionPath,
    hasReader,
    navigable,
    inPath,
    onNavigate,
    revealMovement,
    active?.id,
  ]);
  const pendingReveal = useRef<typeof revealMovement>(undefined);
  useEffect(() => {
    if (!revealMovement) return;
    pendingReveal.current = revealMovement;
    const e = events.find((item) => item.id === revealMovement.id);
    if (!e) return;
    const from = snapshot.view.groupOwners ? (e.sourceOwner ?? e.source) : e.source;
    const to = snapshot.view.groupOwners ? (e.targetOwner ?? e.target) : e.target;
    enter(groups.find((g) => g.members.includes(from) && g.members.includes(to))?.id ?? '');
    chooseRoute(null);
    setFocus(null);
    setNote(null);
    setNodeMenu('');
    setOverview(false);
    setContextPage(0);
    restoreView.current = false;
  }, [revealMovement]);
  const projection = useMemo(() => {
    const map = new Map(topology.map);
    const { edges, internalGroups, isolatedBridges } = topology;
    const routes = new Map(topology.routes);
    const currentEnds = active && topology.endpoints.get(active.id);
    const incident = new Map<string, string[]>();
    const layout = new dagre.graphlib.Graph()
      .setGraph({ rankdir: 'LR', ranksep: reading && compact ? 44 : 86, nodesep: 35 })
      .setDefaultEdgeLabel(() => ({}));
    const keep = new Set<string>();
    if (pageKeys) {
      const included = new Set(pageKeys.slice(page * pageSize, (page + 1) * pageSize));
      for (const id of [...pathSteps.keys(), active?.id]) {
        const ends = id && topology.endpoints.get(id);
        if (!ends) continue;
        keep.add(ends.source);
        keep.add(ends.target);
        included.add(ends.source + '>' + ends.target);
      }
      for (const key of routes.keys()) if (!included.has(key)) routes.delete(key);
    }
    if (reading && currentEnds) {
      const visible = new Set<string>();
      const include = (ends: { source: string; target: string }) => {
        keep.add(ends.source);
        keep.add(ends.target);
        if (ends.source !== ends.target) visible.add(ends.source + '>' + ends.target);
      };
      include(currentEnds);
      if (marketSteps?.has(active.id)) {
        for (const id of marketSteps) {
          const ends = topology.endpoints.get(id);
          if (ends) include(ends);
        }
      }
      const walletOverview = !inPath && snapshot.view.walletAddress && !snapshot.rootEventId;
      if (
        !marketSteps?.has(active.id) &&
        (walletOverview || !compact || currentEnds.source === currentEnds.target)
      ) {
        const radius = walletOverview && !compact ? 5 : 1;
        for (const index of sequence.slice(Math.max(0, cursor - radius), cursor + radius + 1)) {
          const other = events[index] && topology.endpoints.get(events[index].id);
          if (other && (inPath || [other.source, other.target].some((id) => keep.has(id))))
            include(other);
        }
      }
      for (const [key, [edge]] of routes) {
        for (const id of [edge.source, edge.target]) {
          const neighbors = incident.get(id);
          if (neighbors) neighbors.push(key);
          else incident.set(id, [key]);
        }
      }
      if (expansion.event === active?.id) {
        for (const [id, count] of Object.entries(expansion.counts)) {
          if (!keep.has(id) || !count) continue;
          for (const key of (incident.get(id) ?? [])
            .filter((k) => !visible.has(k))
            .slice(0, count)) {
            include(routes.get(key)![0]);
          }
        }
      }
      for (const key of routes.keys()) if (!visible.has(key)) routes.delete(key);
    }
    const hub = snapshot.view.walletAddress;
    const used = new Set([...routes.values()].flatMap(([e]) => [e.source, e.target]));
    for (const id of map.keys())
      if (
        !used.has(id) &&
        !(reading || pageKeys ? keep.has(id) : isolatedBridges.has(id) || internalGroups.has(id)) &&
        !openGroup?.members.includes(id)
      )
        map.delete(id);
    const outgoing = new Map<string, string[]>(),
      incoming = new Map<string, string[]>();
    for (const [edge] of routes.values()) {
      const targets = outgoing.get(edge.source) ?? [],
        sources = incoming.get(edge.target) ?? [];
      targets.push(edge.target);
      sources.push(edge.source);
      outgoing.set(edge.source, targets);
      incoming.set(edge.target, sources);
    }
    const dense = [...outgoing.values(), ...incoming.values()].some((group) => group.length >= 5);
    if (dense && !reading) layout.setGraph({ rankdir: 'LR', ranksep: 290, nodesep: 35 });
    // A dense one-hop wallet fits in chronological rows on the same canvas.
    // Keep the existing directed layout for multihop paths and sparse wallets.
    const timeRows = Boolean(
      !focus &&
      !reading &&
      hub &&
      !snapshot.rootEventId &&
      !snapshot.view.focusEvents?.length &&
      map.size > 9 &&
      [...routes.values()].every(([e]) => e.source === hub || e.target === hub),
    );
    if (timeRows && hub) {
      // Keep first-time senders upstream and first-time recipients downstream.
      // A later transfer back to the same peer uses the return arc on that node.
      const placed = new Set<string>();
      const sides: [string[], string[]] = [[], []];
      for (const edge of edges) {
        const inbound = edge.target === hub;
        const peer = inbound ? edge.source : edge.target;
        if (!map.has(peer) || placed.has(peer)) continue;
        placed.add(peer);
        sides[inbound ? 0 : 1].push(peer);
      }
      map.set(hub, { ...map.get(hub), position: snapshot.view.positions[hub] ?? { x: 0, y: 0 } });
      sides.forEach((peers, side) => {
        const columns = Math.min(3, Math.ceil(peers.length / 5));
        const rows = Math.ceil(peers.length / columns);
        peers.forEach((id, index) => {
          const column = index % columns,
            row = Math.floor(index / columns);
          const n = map.get(id);
          map.set(id, {
            ...n,
            data: { ...n.data, shelf: { column, side: side === 0 ? -1 : 1 } },
            position: snapshot.view.positions[id] ?? {
              x: (side === 0 ? -1 : 1) * (245 + column * 176),
              y: (row - (rows - 1) / 2) * 244,
            },
          });
        });
      });
    } else {
      for (const id of map.keys()) layout.setNode(id, { width: 156, height: 112 });
      for (const [e] of routes.values()) {
        if (focus && e.source === focus.target && e.target === focus.source) continue;
        layout.setEdge(e.source, e.target);
      }
      dagre.layout(layout);
      // A single busy depth can make the fitted diagram hundreds of stations tall.
      // Wrap that depth in reading order while keeping each directed rank together.
      const bounds = layout.graph();
      if (
        overview &&
        !editing &&
        !focus &&
        map.size > 32 &&
        !Object.keys(snapshot.view.positions).length &&
        (bounds.height ?? 0) > 2 * (bounds.width ?? 0)
      ) {
        const ranks = new Map<number, ReturnType<typeof layout.node>[]>();
        for (const id of map.keys()) {
          const point = layout.node(id);
          const rank = ranks.get(point.x);
          if (rank) rank.push(point);
          else ranks.set(point.x, [point]);
        }
        const rowLimit = Math.ceil(Math.sqrt(map.size));
        let left = 78;
        for (const [, rank] of [...ranks].sort(([a], [b]) => a - b)) {
          rank.sort((a, b) => a.y - b.y);
          const columns = Math.ceil(rank.length / rowLimit);
          const rows = Math.ceil(rank.length / columns);
          rank.forEach((point, i) => {
            point.x = left + (i % columns) * 192;
            point.y = (Math.floor(i / columns) - (rows - 1) / 2) * 145;
          });
          left += 192 * columns + 64;
        }
      }
      for (const [id, n] of map) {
        const p = layout.node(id);
        map.set(id, {
          ...n,
          position: (!focus && !reading && snapshot.view.positions[id]) || {
            x: p.x - 78,
            y: p.y - 56,
          },
        });
      }
    }
    return {
      nodes: [...map.values()] as Node[],
      edges,
      routes,
      outgoing,
      incoming,
      timeRows,
      incident,
    };
  }, [
    topology,
    focus,
    snapshot.view,
    openGroup,
    reading,
    overview,
    pageKeys,
    page,
    pageKeys && active,
    pathSteps,
    editing,
    compact,
    reading && step,
    reading && sequence,
    reading && cursor,
    reading && active,
    inPath,
    expansion,
    events,
  ]);
  const largest = useMemo(() => {
    const visible = new Set(topology.edges.map((edge) => (edge.data!.event as Event).id));
    return largestTransfer(
      snapshot,
      events.filter((e) => e.kind === 'transfer' && visible.has(e.id) && BigInt(e.amount) > 0n),
    );
  }, [snapshot, events, topology.edges]);
  const nodes = useMemo(() => {
    const owners = new Map(
      snapshot.transactions.flatMap((t) =>
        t.balances.filter((b) => b.owner).map((b) => [b.account, b.owner!] as const),
      ),
    );
    const grouped = new Map<string, typeof result.balances>();
    for (const b of result.balances) {
      const id = snapshot.view.groupOwners ? (owners.get(b.account) ?? b.account) : b.account;
      grouped.set(id, [...(grouped.get(id) ?? []), b]);
    }
    const previous = new Map<string, typeof result.balances>();
    for (const b of before.balances) {
      const id = snapshot.view.groupOwners ? (owners.get(b.account) ?? b.account) : b.account;
      previous.set(id, [...(previous.get(id) ?? []), b]);
    }
    const covered = new Map<string, string>();
    for (const interval of snapshot.coverage) {
      if (interval.status === 'partial' || !covered.has(interval.address))
        covered.set(
          interval.address,
          interval.status === 'partial' ? 'Partial history window' : 'Verified history window',
        );
    }
    return projection.nodes.map((n) => {
      const balances = grouped.get(n.id) ?? [],
        prior = previous.get(n.id) ?? [],
        primary =
          balances.find((b) => BigInt(b.tracked) > 0n) ?? prior.find((b) => BigInt(b.tracked) > 0n),
        end = primary
          ? balances
              .filter((b) => b.asset.id === primary.asset.id)
              .reduce((sum, b) => sum + BigInt(b.tracked), 0n)
          : 0n,
        start = primary
          ? prior
              .filter((b) => b.asset.id === primary.asset.id)
              .reduce((sum, b) => sum + BigInt(b.tracked), 0n)
          : 0n,
        total = start + ((end - start) * BigInt(Math.round(progress * 1000))) / 1000n;
      const activeSource =
          active &&
          (snapshot.view.groupOwners ? (active.sourceOwner ?? active.source) : active.source),
        activeTarget =
          active &&
          (snapshot.view.groupOwners ? (active.targetOwner ?? active.target) : active.target);
      const around = projection.incident.get(n.id) ?? [];
      const hidden = around.filter((key) => !projection.routes.has(key)).length;
      const expanded = expansion.event === active?.id && !!expansion.counts[n.id];
      const reveal = (more: boolean) => {
        if (!active) return;
        setExpansion((old) => {
          const counts = old.event === active.id ? { ...old.counts } : {};
          if (more) counts[n.id] = (counts[n.id] ?? 0) + 4;
          else delete counts[n.id];
          return { event: active.id, counts };
        });
      };
      const ends = active && topology.endpoints.get(active.id);
      return {
        ...n,
        measured: measured[n.id] ?? { width: 156, height: 112 },
        position: drag[n.id] ?? n.position,
        data: {
          ...n.data,
          amount: primary ? formatAmount(total.toString(), primary.asset.decimals, 4) : undefined,
          symbol: primary?.asset.symbol,
          uncertain: balances.some((b) => b.uncertain),
          branchInfo:
            reading && (hidden || expanded)
              ? {
                  hidden,
                  expanded,
                  coverage: covered.get(n.id) ?? 'History coverage unverified',
                  more: () => reveal(true),
                  fold: () => reveal(false),
                }
              : undefined,
          active: selectedRoute
            ? [selectedRoute.source, selectedRoute.target].includes(n.id)
            : (reading || marketSteps?.has(active?.id ?? '')) && ends
              ? n.id === ends.source || n.id === ends.target
              : focus
                ? [focus.source, focus.target].includes(n.id)
                : active &&
                  (activeSource === n.id || activeTarget === n.id || active.actionId === n.id),
        },
      };
    });
  }, [
    projection.nodes,
    projection.incident,
    projection.routes,
    expansion,
    reading,
    selectedRoute,
    topology.endpoints,
    snapshot.coverage,
    focus,
    result,
    before,
    progress,
    active,
    snapshot.transactions,
    snapshot.view.groupOwners,
    drag,
    measured,
  ]);
  const layoutPositions = useMemo(
    () => new Map(projection.nodes.map((n) => [n.id, n.position])),
    [projection.nodes],
  );
  const shelves = useMemo(
    () =>
      new Map(
        projection.nodes.map((n) => [
          n.id,
          n.data.shelf as { column: number; side: number } | undefined,
        ]),
      ),
    [projection.nodes],
  );
  const routeSummaries = useMemo(() => {
    const pins = new Set([
      ...(snapshot.view.focusEvents ?? []),
      ...(snapshot.view.marketEvents ?? []),
      ...(snapshot.view.pinnedEvents ?? []),
    ]);
    return new Map(
      [...projection.routes].map(([key, group]) => {
        const members = group.map((e) => e.data!.event as Event);
        const summary = summarizeRoute(members, signals, executionKeys);
        const reason = (map: ReadonlyMap<string, string>) => {
          for (const e of members) if (map.has(e.id)) return map.get(e.id);
        };
        return [
          key,
          {
            ...summary,
            members,
            quiet: isQuietRoute(snapshot, members),
            largeReason: reason(significance.large),
            noteReason: reason(significance.noted),
            returnReason: reason(significance.returns),
            pinned:
              members.some((e) => pins.has(e.id) || e.id === snapshot.rootEventId || e.warning) ||
              group.some((e) => (e.data?.assetWarnings as AddressWarning[]).length > 0),
          },
        ];
      }),
    );
  }, [projection.routes, snapshot, significance, signals, executionKeys]);
  const targetUnit = useMemo(
    () =>
      snapshot.view.reverseTrace
        ? snapshot.transactions
            .flatMap((t) => t.events)
            .find((x) => x.id === snapshot.view.reverseTrace?.start)?.asset.symbol
        : undefined,
    [snapshot.transactions, snapshot.view.reverseTrace],
  );
  const amounts = useMemo(
    () => contributions(snapshot),
    [snapshot.transactions, snapshot.view.reverseTrace, snapshot.view.reverseLedgers],
  );
  const edges = useMemo(
    () =>
      [...projection.routes].map(([key, group]) => {
        const pathEdge = group.find((edge) => pathSteps.has((edge.data!.event as Event).id));
        const rootEdge = group.find((edge) => (edge.data!.event as Event).id === largest?.root.id);
        const attributedEdge =
          largest &&
          group.find(
            (edge) => BigInt(largest.allocations[(edge.data!.event as Event).id]?.amount ?? 0) > 0n,
          );
        const selectedId =
          selectedRoute?.source === group[0].source && selectedRoute.target === group[0].target
            ? selectedRoute.eventId
            : undefined;
        const e =
          group.find((edge) => selectedId && (edge.data?.event as Event).id === selectedId) ??
          group.find((edge) => focus && (edge.data?.event as Event).id === focus.eventId) ??
          group.find((edge) => edge.data?.index === step) ??
          pathEdge ??
          rootEdge ??
          attributedEdge ??
          group.reduce<Edge | undefined>(
            (last, edge) =>
              Number(edge.data?.index) <= step &&
              (!last || Number(edge.data?.index) > Number(last.data?.index))
                ? edge
                : last,
            undefined,
          ) ??
          group[0];
        const position = (id: string) => drag[id] ?? layoutPositions.get(id)!;
        const d = e.data as any,
          a = result.allocations[d.event.id];
        const summary = routeSummaries.get(key)!;
        const selected =
          !!selectedId ||
          (focus ? focus.eventId === d.event.id : !selectedRoute && d.index === step);
        const eventSignals = signals.get(d.event.id) ?? [];
        const represented = selected ? eventSignals : summary.common;
        const signal = represented[0],
          secondary = represented.find((s) => s.kind !== signal?.kind);
        const largeReason = selected ? significance.large.get(d.event.id) : summary.largeReason;
        const noteReason = selected ? significance.noted.get(d.event.id) : summary.noteReason;
        const returnReason = selected ? significance.returns.get(d.event.id) : summary.returnReason;
        const color = signal
          ? 'var(--map-' + signal.kind + ')'
          : returnReason
            ? 'var(--map-return)'
            : undefined;
        const quiet =
          summary.quiet &&
          !snapshot.view.showNoiseLabels &&
          !selected &&
          !pathEdge &&
          !summary.pinned &&
          !rootEdge &&
          !attributedEdge &&
          !summary.largeReason &&
          !summary.noteReason &&
          !summary.returnReason &&
          !summary.kinds.length &&
          projection.routes.size > 1;
        const reverse = position(e.source).x >= position(e.target).x;
        const outbound = e.source === snapshot.view.walletAddress;
        const peer = outbound ? e.target : e.source;
        const shelf =
          projection.timeRows && !drag[peer] && !snapshot.view.positions[peer]
            ? shelves.get(peer)
            : undefined;
        const inspect = () => {
          onManual();
          chooseRoute({
            eventId: d.event.id,
            source: e.source,
            target: e.target,
          });
          setNodeMenu('');
        };
        return {
          ...e,
          markerEnd:
            selected || color || rootEdge || attributedEdge
              ? {
                  type: MarkerType.ArrowClosed,
                  width: 14,
                  height: 14,
                  color: selected ? 'var(--accent)' : (color ?? 'var(--largest-flow)'),
                }
              : e.markerEnd,
          id: 'route:' + e.source + '>' + e.target,
          sourceHandle:
            shelf && !outbound && reverse
              ? 'back-out'
              : (shelf && !outbound) || reverse
                ? 'return-out'
                : 'out',
          targetHandle:
            shelf && outbound && reverse
              ? 'back-in'
              : (shelf && outbound) || reverse
                ? 'return-in'
                : 'in',
          data: {
            ...d,
            amounts: group.flatMap((edge) => {
              const ev = edge.data!.event as Event;
              const estimate = amounts.get(ev.id);
              if (!estimate) return [];
              const operation =
                ev.kind === 'unwrap'
                  ? 'WSOL → SOL'
                  : ev.kind === 'wrap'
                    ? 'SOL → WSOL'
                    : ev.kind === 'close'
                      ? 'Close return'
                      : ev.kind === 'rent'
                        ? 'Account funding'
                        : snapshot.view.reverseLedgers?.find((l) => l.id === ev.id)?.swap?.protocol;
              const value = estimate && operation ? operation + ' · ' + estimate : estimate;
              return value
                ? [
                    (group.length > 1
                      ? formatAmount(ev.amount, ev.asset.decimals, ev.asset.decimals) +
                        ' ' +
                        ev.asset.symbol +
                        ' → '
                      : '') +
                      value +
                      (ev.id !== snapshot.view.reverseTrace?.start && targetUnit
                        ? ' ' + targetUnit
                        : ''),
                  ]
                : [];
            }),
            summary,
            largeReason,
            returnReason,
            noteReason,
            largestMark:
              !!rootEdge && (!selected || (rootEdge.data?.event as Event).id === d.event.id),
            secondary,
            signal,
            color,
            quiet,
            inspect,
            pathStep: pathSteps.get(d.event.id),
            pathLength: pathSteps.size,
            openMenu:
              !readonly && onHideTransaction
                ? (ev: ReactMouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const amounts = group.map((edge) => edge.data!.event as Event);
                    setMenu({ x: ev.clientX, y: ev.clientY, events: amounts });
                  }
                : undefined,
            largest: !!rootEdge,
            chain: !!attributedEdge,
            chainUncertain:
              attributedEdge &&
              largest?.allocations[(attributedEdge.data!.event as Event).id]?.status ===
                'uncertain',
            shelf: shelf && { ...shelf, outbound },
            reverse,
            labelSide:
              (projection.outgoing.get(e.source)?.length ?? 0) >= 5
                ? 'target'
                : (projection.incoming.get(e.target)?.length ?? 0) >= 5
                  ? 'source'
                  : undefined,
            count: group.length,
            active: selected,
            progress: focus || selectedId ? 1 : progress,
            future: d.index > step,
            tracked: a && BigInt(a.amount) > 0n,
            uncertain: a?.status === 'uncertain',
          },
        };
      }),
    [
      amounts,
      targetUnit,
      selectedRoute,
      projection.timeRows,
      projection.routes,
      routeSummaries,
      significance,
      signals,
      snapshot.view.showNoiseLabels,
      onHideTransaction,
      largest,
      focus,
      shelves,
      onSelect,
      onManual,
      readonly,
      rf,
      projection.outgoing,
      projection.incoming,
      layoutPositions,
      drag,
      pathSteps,
      snapshot.view.positions,
      snapshot.model,
      result,
      step,
      progress,
    ],
  );
  const frameWidth = useViewportStore((store) => store.width);
  const frameHeight = useViewportStore((store) => store.height);
  // Reserve the actual toolbar width, including the wider focus and pin buttons.
  function fitSourceMap() {
    const visible = rf.getNodes().filter((n) => !n.hidden);
    if (!visible.length || !frameWidth || !frameHeight) return;
    const bounds = rf.getNodesBounds(visible);
    const rail = compact
      ? 0
      : (document.querySelector('.canvas-area .graph-toolbar')?.getBoundingClientRect().width ?? 0);
    const left = Math.min(frameWidth * 0.32, rail + 24),
      right = 20,
      vertical = compact ? 18 : 68;
    const zoom = Math.max(
      0.015,
      Math.min(
        1,
        (frameWidth - left - right) / Math.max(1, bounds.width),
        (frameHeight - 2 * vertical) / Math.max(1, bounds.height),
      ),
    );
    void rf.setViewport({
      zoom,
      x: (frameWidth + left - right) / 2 - (bounds.x + bounds.width / 2) * zoom,
      y: frameHeight / 2 - (bounds.y + bounds.height / 2) * zoom,
    });
  }
  const frameMovement = (ends: { source: string; target: string }) => {
    if (!compact && reading && active && marketSteps?.has(active.id)) {
      void rf.fitView({ padding: 0.1, maxZoom: 1, minZoom: 0.35, duration: 0 });
      return;
    }
    const from = layoutPositions.get(ends.source),
      to = layoutPositions.get(ends.target);
    if (!from && !to) return;
    const a = from ?? to!,
      b = to ?? from!;
    const both =
      Math.abs(a.x - b.x) + 146 <= frameWidth && Math.abs(a.y - b.y) + 172 <= frameHeight;
    // If the loaded layout puts endpoints far apart, anchor to the receiver.
    // The navigator always names both sides, even for a movement inside a group.
    void rf.setCenter((both ? (a.x + b.x) / 2 : b.x) + 78, (both ? (a.y + b.y) / 2 : b.y) + 42, {
      zoom: 1,
      duration: 0,
    });
  };
  useEffect(() => {
    if (!initialized || !rf.viewportInitialized || (follow && !focus)) return;
    if (!focus && restoreView.current && originalView.current) {
      restoreView.current = false;
      void rf.setViewport(originalView.current);
      return;
    }
    const ends = active && topology.endpoints.get(active.id);
    if (reading && ends) {
      frameMovement(ends);
      return;
    }
    const current =
      !overview && (projection.timeRows || compact) && !focus
        ? (projection.edges.find((e) => e.data?.index === step) ??
          (compact ? projection.edges[0] : undefined))
        : undefined;
    if (current && compact && onNavigate) {
      frameMovement(current);
      return;
    }
    if (snapshot.view.reverseTrace && !current && !focus) return fitSourceMap();
    void rf.fitView({
      nodes: current ? [{ id: current.source }, { id: current.target }] : undefined,
      padding: 0.08,
      maxZoom: 1,
      minZoom: overview ? 0.015 : projection.timeRows || (current && compact) ? 0.95 : 0.15,
      duration: 0,
    });
  }, [
    focus,
    initialized,
    rf.viewportInitialized,
    nodes.length,
    snapshot.view.collapseSwaps,
    snapshot.view.groupOwners,
    projection.timeRows,
    compactDock !== undefined,
    reading,
    overview,
    reading && active?.id,
    reading && expansion,
    page,
    frameWidth,
    frameHeight,
  ]);
  useEffect(() => {
    if (initialized && follow && active) {
      const edge = projection.edges.find((e) => e.data?.index === step);
      const source = nodes.find((n) => (edge ? n.id === edge.source : n.data.active));
      const target = edge ? nodes.find((n) => n.id === edge.target) : undefined;
      if (source && onNavigate) {
        frameMovement({ source: source.id, target: target?.id ?? source.id });
      } else if (source)
        rf.setCenter(
          (source.position.x + (target?.position.x ?? source.position.x)) / 2 + 78,
          (source.position.y + (target?.position.y ?? source.position.y)) / 2 + 24,
          {
            zoom: 0.9,
            duration: readonly || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250,
          },
        );
    }
  }, [active?.id, follow, initialized]);
  useEffect(() => {
    if (focus) setFocus(null);
  }, [step]);
  useEffect(() => {
    if (
      !initialized ||
      !rf.viewportInitialized ||
      !active ||
      pendingReveal.current?.id !== active.id ||
      focus ||
      overview
    )
      return;
    const ends = topology.endpoints.get(active.id);
    if (ends && layoutPositions.has(ends.source) && layoutPositions.has(ends.target)) {
      frameMovement(ends);
      pendingReveal.current = undefined;
    }
  }, [
    revealMovement,
    active,
    initialized,
    rf.viewportInitialized,
    topology.endpoints,
    layoutPositions,
    focus,
    overview,
  ]);
  const fittedSources = useRef(reverseFit);
  useEffect(() => {
    if (reverseFit === fittedSources.current) return;
    if (!overview || focus || openGroup) {
      setFocus(null);
      enter('');
      chooseRoute(null);
      setOverview(true);
      return;
    }
    if (!initialized || !rf.viewportInitialized) return;
    const handle = requestAnimationFrame(() => {
      fittedSources.current = reverseFit;
      fitSourceMap();
    });
    return () => cancelAnimationFrame(handle);
  }, [
    reverseFit,
    overview,
    focus,
    openGroup,
    initialized,
    rf.viewportInitialized,
    layoutPositions,
    compact,
  ]);
  // Frame after the graph has measured the new note and closed the transfer popover.
  useEffect(() => {
    if (!locateNote || !rf.viewportInitialized || !initialized || !frameWidth || !frameHeight)
      return;
    const n = locateNote;
    const handle = requestAnimationFrame(() => {
      const v = rf.getViewport();
      const zoom = Math.max(
        0.15,
        Math.min(Math.max(1, v.zoom), (frameWidth - 88) / n.width, (frameHeight - 110) / n.height),
      );
      const x = v.x + n.x * v.zoom,
        y = v.y + n.y * v.zoom;
      if (
        Math.abs(zoom - v.zoom) > 0.01 ||
        x < 60 ||
        y < 46 ||
        x + n.width * v.zoom > frameWidth - 12 ||
        y + n.height * v.zoom > frameHeight - 55
      )
        void rf.setCenter(n.x + n.width / 2 - 24 / zoom, n.y + n.height / 2, { zoom, duration: 0 });
      setLocateNote(null);
    });
    return () => cancelAnimationFrame(handle);
  }, [locateNote, initialized, rf, frameWidth, frameHeight]);
  const visibleNotes = !onNavigate || editing || showNotes ? notes : [];
  const noteNodes: Node[] = visibleNotes.map((n) => ({
    id: n.id,
    type: 'note',
    draggable: !readonly && !!change,
    dragHandle: '.note-grip',
    selectable: false,
    position: drag[n.id] ?? { x: n.x, y: n.y },
    measured: { width: n.width, height: n.height },
    style: { width: n.width, height: n.height },
    data: {
      note: n,
      edit: () => setNote(n),
      update: !readonly && change ? updateNote : undefined,
    },
  }));
  const nodePoint = (id: string) => {
    const n = nodes.find((n) => n.id === id);
    return n ? { x: n.position.x + 78, y: n.position.y + 24 } : null;
  };
  const anchorPoint = (id: string) => {
    const ends = topology.endpoints.get(id);
    if (!ends) return nodePoint(id);
    const a = nodePoint(ends.source),
      b = nodePoint(ends.target);
    return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
  };
  const noteAnchor = note?.anchor ?? (!note?.commentId ? active?.id : undefined);
  const anchoredEvent = note && noteAnchor && events.find((e) => e.id === noteAnchor);
  const selectedSummary =
    selectedRoute && routeSummaries.get(selectedRoute.source + '>' + selectedRoute.target);
  const selectedIndex =
    selectedSummary?.members.findIndex((e) => e.id === selectedRoute?.eventId) ?? -1;
  const selected = selectedSummary?.members[selectedIndex];
  useEffect(() => {
    if (selectedRoute && !selected) chooseRoute(null);
    onPreviewMovement?.(!note && selected ? selected : null);
    return () => onPreviewMovement?.(null);
  }, [selectedRoute, selected, note, onPreviewMovement]);
  const movementOption = (index: number) => {
    const e = selectedSummary!.members[index];
    return (
      <option key={e.id} value={index}>
        {movementAmount(e)} · {movementTime(e)} · {short(e.signature)} / {e.path}
      </option>
    );
  };
  const changeStep = (index: number) => {
    if (!events[index]) return;
    onManual();
    chooseRoute(null);
    setNodeMenu('');
    setOverview(false);
    onNavigate?.(index);
  };
  const fitMap = () => {
    onManual();
    if (reading) setOverview(true);
    else if (snapshot.view.reverseTrace) fitSourceMap();
    else
      void rf.fitView({
        padding: 0.1,
        maxZoom: 1,
        minZoom: 0.015,
      });
  };
  const showPrint = async (all: boolean) => {
    const prev = rf.getViewport();
    if (all) {
      flushSync(() => {
        setOverview(true);
        setPrintingFullMap(true);
        setShowNotes(true);
      });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await rf.fitView({ duration: 0, minZoom: 0.01, maxZoom: 1 });
    }
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        window.addEventListener(
          'afterprint',
          () => {
            if (all)
              flushSync(() => {
                setOverview(overview);
                setPrintingFullMap(false);
                setShowNotes(showNotes);
              });
            void rf.setViewport(prev);
          },
          { once: true },
        );
        const canvas = document.querySelector<HTMLElement>('.canvas-area');
        if (canvas) printBoard(canvas, snapshot);
      }),
    );
  };
  // Only the inspected, visible account owns Delete. Editors, overlays and group selections
  // keep their native keyboard behavior.
  useEffect(() => {
    if (
      !inspected ||
      !onHideAccount ||
      readonly ||
      note ||
      nodeMenu ||
      menu ||
      selectedRoute ||
      picks.length ||
      !nodes.some((n) => n.id === inspected)
    )
      return;
    const hide = (e: KeyboardEvent) => {
      if (
        e.key !== 'Delete' ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (e.target instanceof Element &&
          e.target.closest(
            'input, textarea, select, button, a, [contenteditable], [role="textbox"], [role="dialog"], .react-flow__node-note',
          )) ||
        !events.some((event) => eventAccounts(event).includes(inspected))
      )
        return;
      e.preventDefault();
      onHideAccount(inspected);
    };
    window.addEventListener('keydown', hide);
    return () => window.removeEventListener('keydown', hide);
  }, [
    inspected,
    onHideAccount,
    readonly,
    note,
    nodeMenu,
    menu,
    selectedRoute,
    picks,
    nodes,
    events,
  ]);
  const activityRecord = standaloneActivity(snapshot);
  return (
    <ReactFlow
      deleteKeyCode={null}
      nodes={[...nodes.map((n) => ({ ...n, selected: picks.includes(n.id) })), ...noteNodes]}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      minZoom={0.015}
      maxZoom={1.8}
      onEdgeClick={(_, edge) => (edge.data?.inspect as (() => void) | undefined)?.()}
      onNodeClick={(ev, n) => {
        if (n.type === 'note') return;
        chooseRoute(null);
        if (
          editing &&
          (ev.shiftKey || (compactDock !== undefined && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(n.id)))
        ) {
          pick((list) => (list.includes(n.id) ? list.filter((a) => a !== n.id) : [...list, n.id]));
          return;
        }
        if (groups.some((g) => g.id === n.id)) {
          setNodeMenu(n.id);
          return;
        }
        const output = 'poolOutput' in n.data ? n.data.poolOutput : undefined;
        if (output) {
          const index = events.findIndex((e) => e.id === output);
          if (index >= 0) onNavigate?.(index);
        }
        onSelect(n.id);
      }}
      onSelectionEnd={() => {
        if (editing) {
          const ids = rf
            .getNodes()
            .filter((n) => n.selected && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(n.id))
            .map((n) => n.id);
          if (ids.length) pick(ids);
        }
      }}
      onNodeContextMenu={(e, n) => {
        if (!readonly) {
          e.preventDefault();
          if (n.type === 'note') setNote(notes.find((item) => item.id === n.id) ?? null);
          else setNodeMenu(n.id);
        }
      }}
      onNodeDoubleClick={(_, n) => {
        if (n.type === 'note' && !readonly) setNote(notes.find((item) => item.id === n.id) ?? null);
        if (groups.some((g) => g.id === n.id)) {
          enter(n.id);
          setNodeMenu('');
          pick([]);
        }
      }}
      onDoubleClick={(e) => {
        if (editing && (e.target as Element).classList.contains('react-flow__pane'))
          composeNote(undefined, coordinate(e.clientX, e.clientY));
      }}
      onNodesChange={(changes) => {
        const dimensions = changes.getByType('dimensions').filter((c) => c.dimensions);
        if (dimensions.length)
          setMeasured((old) => {
            const next = { ...old };
            let changed = false;
            for (const c of dimensions) {
              if (
                old[c.id]?.width !== c.dimensions!.width ||
                old[c.id]?.height !== c.dimensions!.height
              ) {
                next[c.id] = c.dimensions!;
                changed = true;
              }
            }
            return changed ? next : old;
          });
        const updates = changes.getByType('position').filter((c) => c.position);
        if (updates.length)
          setDrag((old) => ({
            ...old,
            ...Object.fromEntries(updates.map((c) => [c.id, (c as any).position])),
          }));
      }}
      onNodeDragStop={(_, n) => {
        const sticky = notes.find((x) => x.id === n.id);
        if (sticky) updateNote({ ...sticky, ...n.position });
        else onPosition(n.id, n.position.x, n.position.y);
        setDrag({});
      }}
      onMoveStart={(e) => {
        if (e) {
          restoreView.current = false;
          onManual();
        }
      }}
      nodesDraggable={editing && !readonly && !focus}
      nodesConnectable={false}
      onPaneClick={() => {
        onSelect('');
        chooseRoute(null);
        setNodeMenu('');
        pick([]);
      }}
      proOptions={{ hideAttribution: true }}
      onlyRenderVisibleElements={!readonly}
    >
      {!!onNavigate && (hasReader || overview || snapshot.view.reverseTrace) && (
        <ReadableCaptions />
      )}
      <div className="canvas-stamp">
        Stria ·{' '}
        {new Date(snapshot.savedAt ?? snapshot.createdAt)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19)}{' '}
        UTC
      </div>
      <ViewportPortal>
        {visibleNotes.map((n) => {
          if (!n.anchor) return null;
          const target = anchorPoint(n.anchor);
          const position = drag[n.id] ?? n;
          return (
            target && (
              <svg key={n.id} className="note-leader">
                <line
                  style={{ stroke: stripe[noteColor(n)] }}
                  x1={position.x + 12}
                  y1={position.y + 12}
                  x2={target.x}
                  y2={target.y}
                />
              </svg>
            )
          );
        })}
      </ViewportPortal>
      {document.getElementById('board-controls') &&
        createPortal(
          <>
            {onNavigate && !editing && !openGroup && (hasReader || notes.length > 0) && (
              <div className="reading-bar" aria-label="Map reading controls" role="region">
                {hasReader && active && (
                  <>
                    <div className="reading-nav" aria-label="Step navigation">
                      <button
                        aria-label="Previous map step"
                        disabled={cursor === 0}
                        onClick={() => changeStep(sequence[cursor - 1])}
                      >
                        <ChevronLeft />
                      </button>
                      <span>
                        {inPath ? 'Path' : 'Transfer'} <b>{cursor + 1}</b> / {sequence.length}
                      </span>
                      <button
                        aria-label="Next map step"
                        disabled={cursor === sequence.length - 1}
                        onClick={() => changeStep(sequence[cursor + 1])}
                      >
                        <ChevronRight />
                      </button>
                    </div>
                    <div className="reading-transfer" aria-live="polite">
                      <strong>
                        {formatAmount(active.amount, active.asset.decimals, active.asset.decimals)}{' '}
                        {active.asset.symbol}
                      </strong>
                      <span
                        title={
                          (active.sourceOwner ?? active.source) +
                          ' → ' +
                          (active.targetOwner ?? active.target)
                        }
                      >
                        {(active.kind === 'wrap' || active.kind === 'unwrap') &&
                        (active.sourceOwner ?? active.source) ===
                          (active.targetOwner ?? active.target)
                          ? (active.kind === 'unwrap' ? 'Unwrap' : 'Wrap') +
                            ' at ' +
                            short(active.targetOwner ?? active.target)
                          : short(active.sourceOwner ?? active.source) +
                            ' → ' +
                            short(active.targetOwner ?? active.target)}
                      </span>
                    </div>
                    <small
                      className="reading-scope"
                      title="Directed connections in the current filtered map. Additional wallet history may be available."
                    >
                      {projection.routes.size} / {topology.routes.size} map links
                    </small>
                    <button
                      className="reading-toggle"
                      aria-label={reading ? 'Show entire map' : 'Read step on map'}
                      onClick={() => {
                        if (reading) fitMap();
                        else
                          changeStep(
                            inPath || !navigable.path.length ? step : navigable.path.at(-1)!,
                          );
                      }}
                    >
                      <MapIcon /> {reading ? 'Overview' : 'Read step'}
                    </button>
                  </>
                )}
                {notes.length > 0 && (
                  <button
                    className="reading-notes"
                    aria-label={showNotes ? 'Hide notes on map' : 'Show notes on map'}
                    title={showNotes ? 'Hide notes on map' : 'Show notes on map'}
                    aria-pressed={showNotes}
                    onClick={() => {
                      if (!showNotes && notes.length === 1) showNote(notes[0]);
                      setShowNotes(!showNotes);
                    }}
                  >
                    <MessageSquare />{' '}
                    {(!compact || !hasReader) && (showNotes ? 'Hide notes' : 'Show notes')}{' '}
                    {notes.length}
                  </button>
                )}
              </div>
            )}
            {pageKeys && (
              <div className="map-context-pages" aria-label="Map overview pages" role="region">
                <span>
                  {projection.routes.size} of {topology.routes.size} links · earliest first · path
                  and selection pinned
                </span>
                <button
                  aria-label="Previous links page"
                  disabled={page === 0}
                  onClick={() => setContextPage(page - 1)}
                >
                  <ChevronLeft />
                </button>
                <b>
                  {page + 1} / {pageCount}
                </b>
                <button
                  aria-label="Next links page"
                  disabled={page + 1 === pageCount}
                  onClick={() => setContextPage(page + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
            {openGroup && (
              <button className="board-tools" onClick={() => enter('')}>
                ← All addresses / {openGroup.name}
              </button>
            )}
            {editing && !openGroup && (
              <div className="board-tools">
                <button onClick={() => composeNote()}>+ Note</button>
                <button onClick={openNotes}>Note index</button>
                <button onClick={undo}>Undo</button>
                {picks.length < 2 && (
                  <small>
                    {compactDock !== undefined
                      ? 'Tap addresses to group them'
                      : 'Shift-click addresses to group them'}
                  </small>
                )}
                {picks.length >= 2 && (
                  <>
                    <button onClick={() => findLinks?.(picks)}>Find connection</button>
                    <input
                      aria-label="Group name"
                      placeholder="Group name"
                      value={groupName}
                      onChange={(e) => nameGroup(e.target.value)}
                    />
                    <button
                      disabled={
                        !groupName.trim() ||
                        picks.some(
                          (a) =>
                            groups.some((g) => g.members.includes(a)) ||
                            !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a),
                        )
                      }
                      onClick={() => {
                        change?.({
                          manualGroups: [
                            ...groups,
                            {
                              id: 'group:' + crypto.randomUUID(),
                              members: picks,
                              name: groupName.trim(),
                            },
                          ],
                        });
                        pick([]);
                        nameGroup('');
                      }}
                    >
                      Group {picks.length}
                    </button>
                  </>
                )}
              </div>
            )}
          </>,
          document.getElementById('board-controls')!,
        )}
      <CompactSlot host={compactDetail}>
        {nodeMenu && !note && (
          <div className="board-pop">
            <strong>{groups.find((g) => g.id === nodeMenu)?.name ?? short(nodeMenu)}</strong>
            {groups.some((g) => g.id === nodeMenu) ? (
              <>
                <button
                  onClick={() => {
                    enter(nodeMenu);
                    setNodeMenu('');
                  }}
                >
                  Open group
                </button>
                {editing && (
                  <button
                    onClick={() => {
                      change?.({ manualGroups: groups.filter((g) => g.id !== nodeMenu) });
                      setNodeMenu('');
                    }}
                  >
                    Ungroup
                  </button>
                )}
              </>
            ) : (
              <>
                <button onClick={() => composeNote(nodeMenu)}>Attach note</button>
                {!readonly &&
                  onHideAccount &&
                  events.some((e) => eventAccounts(e).includes(nodeMenu)) && (
                    <button
                      onClick={() => {
                        onHideAccount(nodeMenu);
                        setNodeMenu('');
                      }}
                    >
                      Hide account
                    </button>
                  )}
              </>
            )}
            <button onClick={() => setNodeMenu('')}>Close</button>
          </div>
        )}
        {selectedRoute && selected && !note && (
          <>
            {compactDetail === undefined && (
              <TransferPointer
                route={'route:' + selectedRoute.source + '>' + selectedRoute.target}
              />
            )}
            <div className="board-pop transfer-callout" role="region" aria-label="Transfer detail">
              {selectedSummary && selectedSummary.members.length > 1 && (
                <>
                  <span className="route-breakdown">
                    <MapGlyph kind={selectedSummary.identical ? 'repeat' : 'mixed'} />
                    {selectedSummary.count}
                  </span>
                  <small className="route-totals">
                    {selectedSummary.amounts.map((amount) => (
                      <span key={amount}>Σ {amount}</span>
                    ))}
                  </small>
                  <select
                    aria-label="Choose movement"
                    value={selectedIndex}
                    onChange={(e) =>
                      chooseRoute({
                        ...selectedRoute,
                        eventId: selectedSummary.members[Number(e.target.value)].id,
                      })
                    }
                  >
                    {selectedSummary.batches.map((indices) =>
                      indices.length === 1 ? (
                        movementOption(indices[0])
                      ) : (
                        <optgroup
                          key={indices[0]}
                          label={
                            indices.length +
                            ' matching movements · ' +
                            movementAmount(selectedSummary.members[indices[0]]) +
                            ' each'
                          }
                        >
                          {indices.map(movementOption)}
                        </optgroup>
                      ),
                    )}
                  </select>
                </>
              )}
              <strong>
                {formatAmount(selected.amount, selected.asset.decimals, selected.asset.decimals)}{' '}
                {selected.asset.symbol}
              </strong>
              <PathAmounts s={snapshot} event={selected} compact />
              {(signals.get(selected.id) ?? []).map((signal, index) => (
                <span
                  key={index}
                  className="route-detail-signal"
                  style={{ color: 'var(--map-' + signal.kind + ')' }}
                  title={signal.detail}
                >
                  <MapGlyph kind={signal.kind} /> {signal.label}
                </span>
              ))}
              <span>
                {short(selected.sourceOwner ?? selected.source)} →{' '}
                {short(selected.targetOwner ?? selected.target)}
              </span>
              <small>{movementTime(selected)}</small>
              <div>
                {hasReader && overview && (
                  <button onClick={() => changeStep(events.findIndex((e) => e.id === selected.id))}>
                    Read this step
                  </button>
                )}
                <code title={selected.signature}>{short(selected.signature, 8)}</code>{' '}
                <button onClick={() => void navigator.clipboard.writeText(selected.signature)}>
                  Copy signature
                </button>
              </div>
              <div>
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={'https://solscan.io/tx/' + selected.signature}
                >
                  Solscan ↗
                </a>{' '}
                ·{' '}
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={'https://explorer.solana.com/tx/' + selected.signature}
                >
                  Solana Explorer ↗
                </a>
              </div>
              <div>
                <button
                  onClick={() => {
                    onSelect(selected.id);
                    chooseRoute(null);
                  }}
                >
                  Details
                </button>
                {!readonly && <button onClick={() => composeNote(selected.id)}>Note</button>}
                <button
                  onClick={() => {
                    originalView.current = rf.getViewport();
                    setFocus({
                      source: selectedRoute.source,
                      target: selectedRoute.target,
                      eventId: selected.id,
                      index: events.findIndex((e) => e.id === selected.id),
                    });
                    chooseRoute(null);
                  }}
                >
                  Isolate
                </button>
                <button onClick={() => chooseRoute(null)}>Close</button>
              </div>
            </div>
          </>
        )}
      </CompactSlot>
      {note && (
        <NoteForm
          key={note.id}
          note={note}
          attachment={
            noteAnchor
              ? {
                  id: noteAnchor,
                  label: anchoredEvent
                    ? movementAmount(anchoredEvent) + ' · ' + short(anchoredEvent.signature)
                    : short(noteAnchor),
                }
              : undefined
          }
          close={() => setNote(null)}
          save={(n) => {
            updateNote(n);
            showNote(n);
          }}
          remove={() => {
            change?.({ canvasNotes: notes.filter((n) => n.id !== note.id) });
            setNote(null);
          }}
        />
      )}
      <CompactSlot host={compactTools}>
        {!readonly && (
          <div className="board-print">
            <button onClick={() => showPrint(false)}>Print view</button>
            <button onClick={() => showPrint(true)}>Print full map</button>
          </div>
        )}
      </CompactSlot>
      {menu && onHideTransaction && (
        <div
          ref={menuRef}
          popover="auto"
          className="edge-menu nodrag nopan nowheel"
          aria-label="Transaction actions"
          onToggle={(e) => {
            if (e.newState === 'closed') setMenu(null);
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          {(() => {
            const groups = new Map<string, Event[]>();
            for (const e of menu.events) {
              const members = groups.get(e.signature);
              if (members) members.push(e);
              else groups.set(e.signature, [e]);
            }
            return (
              <>
                {groups.size > 1 && <strong>Hide a transaction</strong>}
                {[...groups].map(([sig, members]) => (
                  <button
                    key={sig}
                    title={sig}
                    onClick={() => {
                      setMenu(null);
                      if (focus) leaveFocus();
                      onHideTransaction(sig);
                    }}
                  >
                    {groups.size === 1 ? (
                      'Hide transaction'
                    ) : (
                      <>
                        {assetTotals(members)
                          .map(
                            ({ asset, amount }) =>
                              formatAmount(amount.toString(), asset.decimals, asset.decimals) +
                              ' ' +
                              asset.symbol,
                          )
                          .join(' + ')}
                        <small>{short(sig, 8)}</small>
                      </>
                    )}
                  </button>
                ))}
              </>
            );
          })()}
        </div>
      )}
      <CompactSlot host={compactTools}>
        {!focus && largest && !readonly && (
          <button
            className="largest-key secondary nodrag nopan"
            title={`Largest visible transfer${largest.sameAsset ? ' in this asset' : ' by historical USD value'}. ${largest.sameAsset ? '' : largest.unpriced + ' unpriced transfers excluded. '}${snapshot.model} estimates onward flow in loaded history; dashed lines indicate uncertainty. Open transfer.`}
            onClick={() => {
              if (reading) {
                const index = events.findIndex((event) => event.id === largest.root.id);
                if (index >= 0) changeStep(index);
                onSelect(largest.root.id);
                return;
              }
              const chainNodes = new Set(
                edges
                  .filter((e) => e.data.chain || e.data.largest)
                  .flatMap((e) => [e.source, e.target]),
              );
              onManual();
              onSelect(largest.root.id);
              void rf.fitView({
                nodes: [...chainNodes].map((id) => ({ id })),
                padding: 0.16,
                maxZoom: 1,
              });
            }}
          >
            <span aria-hidden="true">━</span> {largest.sameAsset ? 'Largest' : 'Largest priced'} ·{' '}
            {Number.isFinite(largest.value) && !largest.sameAsset
              ? new Intl.NumberFormat('en-US', {
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: 2,
                }).format(largest.value)
              : formatAmount(largest.root.amount, largest.root.asset.decimals, 4) +
                ' ' +
                largest.root.asset.symbol}
            {' · '}
            {edges.some((e) => e.data.chain && !e.data.largest)
              ? snapshot.model + ' chain'
              : largest.pool
                ? venueName(largest.pool) + ' · Market Replay'
                : 'No onward link shown'}
          </button>
        )}
      </CompactSlot>
      <CompactSlot host={compactDock}>
        {focus && (
          <button className="branch-back secondary nodrag nopan" onClick={leaveFocus}>
            ← Back to map
          </button>
        )}
      </CompactSlot>
      {compactDock &&
        createPortal(
          <button aria-label="Fit map" onClick={fitMap}>
            <Scan size={17} />
          </button>,
          compactDock,
        )}
      {compactDock === undefined && !readonly && (
        <Controls showInteractive={false} showFitView={false} orientation="horizontal">
          <ControlButton
            className="react-flow__controls-fitview"
            aria-label="Fit map"
            title="Fit map"
            onClick={fitMap}
          >
            <Scan size={16} />
          </ControlButton>
        </Controls>
      )}
      {!nodes.length &&
        (activityRecord ? (
          <div className="graph-empty">
            <TransactionActivity tx={activityRecord} />
            <p>
              <button
                className="secondary nodrag nopan"
                style={{ pointerEvents: 'auto' }}
                onClick={() => onSelect(activityRecord.signature)}
              >
                View transaction
              </button>
            </p>
          </div>
        ) : (
          <div className="graph-empty">
            <Route size={28} />
            <p>No visible transfers</p>
            <span>
              {snapshot.view.walletAddress && !snapshot.rootEventId
                ? 'Lower the USD minimum to see smaller transfers. Set it to 0 to include unpriced assets.'
                : 'Adjust the asset or amount filter.'}
            </span>
          </div>
        ))}
    </ReactFlow>
  );
}
export function Graph(props: Parameters<typeof Canvas>[0]) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

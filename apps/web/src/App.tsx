import { track } from './activity';
import { TokenMarkets } from './TokenMarket';
import { TokenIcon, TokenSource } from './TokenIcon';
import type { ReverseOptions } from '../../../packages/core/reverse-trace';
import { SourceBalance, SourceMap } from './SourceMap';
import type { ReverseControls } from './ReverseTrace';
import { CompactSlot, useCompactLayout } from './CompactSlot';
import { OpeningCase, readJournal, type OpeningState } from './CaseOpening';
import type { CaseOpening } from '../../../packages/core/case-opening';
import { Connections } from './Connections';
import { MapDiscover } from './MapDiscover';
import { HiddenItems } from './HiddenItems';
import {
  allowedOnMap,
  endpoints,
  restorePatch,
  revealPatch,
  type HiddenItem,
} from './map-visibility';
import { MapHighlightCommands, MapSignalKey, MovementEvidence } from './MapSignalKey';
import { mapSignals, type MapSignalKind } from '../../../packages/core/map-signals';
import { swapProceedsAtAuthority } from '../../../packages/core/swap-proceeds';
import { swapAccounts, swapLegs } from './swap-legs';
import { usdValue } from '../../../packages/core/valuation';
import { walletTransfers } from './Graph';
import type { NoteTools } from './BoardNote';
import { noteColor, stripe } from './canvas-notes';
import { SaleGraph } from './SaleGraph';
import { decodedSales, saleAlerts } from '../../../packages/core/sale-alerts';
import { PoolGraph } from './PoolGraph';
import { poolMovements } from '../../../packages/core/liquidity';
import { FlowAnalysis } from './FlowAnalysis';
import { screenEvents, assetTotals } from '../../../packages/core/flow-analysis';
import {
  addressWarnings,
  warningStatus,
  type WarningIndex,
} from '../../../packages/core/address-warnings';
import { BridgeReceipt } from './BridgeReceipt';
import { accountLabel, labelRole, bridgeDestination } from '../../../packages/core/entities';
import { TransferResult, type HistoryControls } from './TransferResult';
import { MarketReplay } from './MarketReplay';
import { MovementTimeline } from './MovementTimeline';
import { standaloneActivity } from './TransactionActivity';
import { NoncePanel, nonceTitle } from './NoncePanel';
import { AssetSources, useSourceSearch } from './AssetSources';
import { savedExecution, venueName } from './market-map';
import { CurrentPathLine } from './PathAmounts';
import { resolveConnectionPath } from '../../../packages/core/path-attribution';
import { initialEvidenceStep } from './path-view';
import { incidentAddress, modelResult } from '../../../packages/core/incidents';
import { Outcome } from './Outcome';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleHelp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FolderOpen,
  Layers,
  Link2,
  LoaderCircle,
  LocateFixed,
  Maximize2,
  Minimize2,
  MessageSquare,
  SquarePen,
  Moon,
  Play,
  Pause,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Waypoints,
  X,
  Upload,
  GitBranch,
  RotateCcw,
  Square,
  AlertTriangle,
  Save,
} from 'lucide-react';
import { api, post } from './api';
import { parseSearch } from '../../../packages/core/search';
import { Graph, allGraphEvents, contextEvents, eventList, fullResult } from './Graph';
import { calculate } from '../../../packages/core/trace';
import {
  walletWindowFor,
  defaultTraceDepth,
  maxTraceDepth,
  formatAmount,
  parseAmount,
  short,
  type Snapshot,
  type Coverage,
  type Event,
  type Model,
} from '../../../packages/core/types';

function RiskLabels({ address, index }: { address: string; index?: WarningIndex }) {
  return (
    <>
      {addressWarnings(address, index).map((w) => (
        <a
          key={w.source}
          className={'address-warning risk-' + w.status}
          href={w.source}
          target="_blank"
          rel="noreferrer"
        >
          <AlertTriangle size={13} /> {warningStatus[w.status]} · {w.title} · {w.publisher} ↗
        </a>
      ))}
    </>
  );
}

function ParticipantLabel({ s, address }: { s: Snapshot; address: string }) {
  const label = accountLabel(s, address);
  return label ? (
    <>
      <RiskLabels address={address} index={s.addressWarnings} />
      <a href={label.source} target="_blank" rel="noreferrer">
        {label.label} · {labelRole(label)} ↗
      </a>
      {!!label.references?.length && (
        <details>
          <summary>Other source labels ({label.references.length})</summary>
          {label.references.map((r) => (
            <p key={r.source + r.label}>
              <a href={r.source} target="_blank" rel="noreferrer">
                {r.label} · {r.role} ↗
              </a>
            </p>
          ))}
        </details>
      )}
    </>
  ) : (
    <RiskLabels address={address} index={s.addressWarnings} />
  );
}

function IconButton({
  label,
  children,
  onClick,
  active = false,
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={`icon-button ${active ? 'selected' : ''}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    ref.current?.scrollTo(0, 0);
  }, [title]);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-heading">
        <h2>{title}</h2>
        <IconButton label="Close" onClick={close}>
          <X size={19} />
        </IconButton>
      </div>
      {children}
    </dialog>
  );
}
function CopyValue({ value, full = false }: { value: string; full?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  return (
    <button
      className="copy-value"
      title={value}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          setCopyError(true);
          return;
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      <span className="mono">{copyError || full ? value : short(value, 10)}</span>
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}
function money(s: Snapshot, e: Event, current = false) {
  const value = usdValue(s, e, current);
  return value !== null
    ? new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 2,
      }).format(value)
    : 'No price available';
}
const explorer = (signature: string) => `https://solscan.io/tx/${signature}`;
function Inspector({
  s,
  shareToken,
  onReveal,
  onMapRoute,
  onLoadPayments,
  selection,
  step,
  onSelect,
  onSeek,
  onRoot,
  onClose,
  onHide,
  onCurate,
  stopReason,
  onFunding,
  sourceSearch,
  reverse,
  onAddSource,
  historyControls,
  readonly,
}: {
  s: Snapshot;
  shareToken: string | null;
  onReveal: (event: Event, relatedIds?: string[], base?: Snapshot) => void;
  onMapRoute: (tx: Snapshot['transactions'][number], ids: string[], event: Event) => void;
  onLoadPayments?: (event: Event) => void;
  selection: string;
  step: number;
  onSelect: (id: string) => void;
  onSeek: (index: number) => void;
  onRoot: (e: Event) => void;
  onClose: () => void;
  onHide: (id: string) => void;
  stopReason?: string;
  onCurate: (signature: string, only: boolean) => void;
  onFunding: (address: string) => void;
  sourceSearch: ReturnType<typeof useSourceSearch>;
  reverse?: ReverseControls;
  onAddSource: (anchor: Event, credit: Event) => void;
  historyControls: HistoryControls;
  readonly: boolean;
}) {
  const [tab, setTab] = useState('Overview'),
    [raw, setRaw] = useState<any>(null),
    [rawError, setRawError] = useState('');
  const events = eventList(s),
    e = s.transactions.flatMap((t) => t.events).find((e) => e.id === selection),
    action = s.transactions
      .flatMap((t) => t.actions)
      .find((a) => a.id === selection || a.id === e?.actionId),
    tx = s.transactions.find(
      (t) =>
        t.signature === selection ||
        t.signature === e?.signature ||
        t.signature === action?.signature,
    );
  const leg = e && tx ? swapLegs(tx).get(e.id) : undefined;
  const signals = e ? mapSignals(s).get(e.id) : undefined;
  const swapAmount = (ids: string[]) =>
    tx?.events
      .filter((event) => ids.includes(event.id))
      .map((event, i) => (
        <span key={event.id}>
          {i > 0 ? ' + ' : null}
          <TokenIcon event={event} time={event.time} asset={event.asset} />
          {formatAmount(event.amount, event.asset.decimals, event.asset.decimals)}{' '}
          {event.asset.symbol}
        </span>
      ));
  const result = useMemo(
    () => (e ? fullResult(s) : calculate(s, events[Math.min(step, events.length - 1)]?.id)),
    [s, step, e],
  );
  const mapped = useMemo(() => new Set(events.map((event) => event.id)), [events]);
  const loaded = useMemo(
    () => allGraphEvents(s),
    [s.transactions, s.view.showFees, s.view.pinnedEvents],
  );
  const swapEvidence = swapAccounts(s.transactions).get(selection);
  const label = accountLabel(s, selection);
  const balances = useMemo(() => {
    if (e || action || tx) return [];
    const accounts = new Set([selection]);
    for (const t of s.transactions)
      for (const b of t.balances) if (b.owner === selection) accounts.add(b.account);
    return result.balances.filter((b) => accounts.has(b.account));
  }, [e, action, tx, selection, s.transactions, result]);
  useEffect(() => {
    setTab(tx?.signature === selection ? 'Sources & raw' : 'Overview');
    setRaw(null);
    setRawError('');
  }, [selection]);
  const networkFee = tx?.events.find((event) => event.kind === 'fee' && event.path === 'fee');
  const incident = incidentAddress(selection);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [tx?.signature]);
  function showMovement(event: Event, relatedIds?: string[]) {
    setExpanded(false);
    setTab('Overview');
    onReveal(event, relatedIds);
  }
  const tabs = ['Overview', 'Timeline', 'Sources & raw'];
  return (
    <aside className="inspector" data-expanded={expanded} data-inspected-event={e?.id}>
      <div className="inspector-head">
        <div>
          <h2>
            {leg
              ? leg.action.protocol + ' swap'
              : e
                ? e.kind === 'tip'
                  ? 'Jito tip'
                  : (signals?.[0]?.label ?? 'Transfer')
                : action
                  ? venueName(action)
                  : tx
                    ? 'Transaction'
                    : (label?.label ?? 'Account')}
          </h2>
        </div>
        <button
          className="icon-button inspector-size"
          aria-label={expanded ? 'Show map alongside inspector' : 'Expand inspector'}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </button>
        <IconButton label="Close inspector" onClick={onClose}>
          <X size={18} />
        </IconButton>
      </div>
      {stopReason && <p className="notice">Branch boundary · {stopReason}</p>}
      {tx && !readonly && !standaloneActivity(s) && (
        <div className="curation-actions">
          <button onClick={() => onCurate(tx.signature, false)}>Hide transaction</button>
          <button onClick={() => onCurate(tx.signature, true)} title="Keep only this transaction">
            Isolate transaction
          </button>
        </div>
      )}
      <div className="tabs" role="tablist">
        {tabs.map((t, i) => (
          <button
            role="tab"
            aria-selected={tab === t}
            tabIndex={tab === t ? 0 : -1}
            key={t}
            onClick={() => setTab(t)}
            onKeyDown={(ev) => {
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                ev.preventDefault();
                const next = (i + (ev.key === 'ArrowRight' ? 1 : 2)) % 3;
                setTab(tabs[next]);
                (ev.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
              }
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="inspector-scroll" key={selection + tab}>
        {tab === 'Overview' && (
          <>
            {tx && !e && <NoncePanel tx={tx} />}
            {tx && (
              <MarketReplay
                key={selection}
                s={s}
                tx={tx}
                selected={e}
                action={leg?.action ?? action}
                shareToken={shareToken}
                open={showMovement}
                mapRoute={readonly ? undefined : onMapRoute}
                highlight={(event, stage) => {
                  const index = events.findIndex((e) => e.id === event.id);
                  if (index >= 0) onSeek(index);
                  if (tx.actions.some((a) => a.id === stage.id)) onSelect(stage.id);
                }}
                follow={onLoadPayments}
                disabled={historyControls.disabled}
              />
            )}
            {e ? (
              <>
                {leg?.action.swap && (
                  <section className="swap-summary">
                    <strong>
                      {swapAmount(leg.action.swap.input)} → {swapAmount(leg.action.swap.output)}
                    </strong>
                    <small>
                      Selected transfer · Swap {leg.side} · Instruction {leg.action.path}
                    </small>
                  </section>
                )}
                <div className="movement-title">
                  <div className="inspector-amount">
                    {formatAmount(e.amount, e.asset.decimals, e.asset.decimals)}{' '}
                    <small>
                      <TokenIcon event={e} time={e.time} fallback asset={e.asset} size={20} />
                      {e.asset.symbol}
                    </small>
                  </div>
                  <button onClick={() => showMovement(e)}>
                    <LocateFixed size={14} />{' '}
                    {mapped.has(e.id) ? 'Show on map' : readonly ? 'Show in preview' : 'Add to map'}
                  </button>
                </div>
                <div className="movement-parties">
                  {short(e.sourceOwner ?? e.source)} → {short(e.targetOwner ?? e.target)}
                  <small>
                    {e.time
                      ? new Date(e.time * 1000).toISOString().slice(0, 19).replace('T', ' ') +
                        ' UTC'
                      : 'Slot ' + e.slot}
                  </small>
                  {usdValue(s, e) !== null && <small>{money(s, e)} at observation</small>}
                </div>
                <section className="mint-identity">
                  <TokenSource asset={e.asset} />
                  {e.asset.mint !== 'SOL' && (
                    <>
                      <CopyValue full value={e.asset.mint} />
                      <a
                        href={'https://solscan.io/token/' + e.asset.mint}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Solscan ↗
                      </a>
                    </>
                  )}
                </section>
                {e.warning && <p className="notice">{e.warning}</p>}
                <AssetSources
                  key={e.id}
                  s={s}
                  event={e}
                  reverse={reverse}
                  search={sourceSearch}
                  add={readonly ? undefined : onAddSource}
                  reveal={showMovement}
                  disabled={!!historyControls.disabled}
                />
                <MovementEvidence signals={signals} />
                <TransferResult s={s} event={e} {...historyControls} />
                {tx && <NoncePanel tx={tx} selectedPath={e.path} />}
                <div className="flow-participants">
                  <label>FROM</label>
                  <CopyValue value={e.sourceOwner ?? e.source} />
                  <ParticipantLabel s={s} address={e.sourceOwner ?? e.source} />
                  <span className="vertical-line" />
                  <label>TO</label>
                  <CopyValue value={e.targetOwner ?? e.target} />
                  <ParticipantLabel s={s} address={e.targetOwner ?? e.target} />
                </div>
                <ParticipantLabel s={s} address={e.asset.mint} />
                {networkFee && accountLabel(s, networkFee.source) && (
                  <div>
                    <small>
                      Network fee payer ·{' '}
                      {formatAmount(
                        networkFee.amount,
                        networkFee.asset.decimals,
                        networkFee.asset.decimals,
                      )}{' '}
                      SOL
                    </small>
                    <br />
                    <ParticipantLabel s={s} address={networkFee.source} />
                  </div>
                )}
                {tx?.instructionPrograms?.some((a) => accountLabel(s, a)) && (
                  <details>
                    <summary>Recognized programs in this transaction</summary>
                    {tx.instructionPrograms
                      .filter((a) => accountLabel(s, a))
                      .map((a) => (
                        <div key={a}>
                          <ParticipantLabel s={s} address={a} />
                        </div>
                      ))}
                  </details>
                )}
                <div className="facts">
                  <div>
                    <span>Attribution model</span>
                    <b>{s.model}</b>
                  </div>
                  <div>
                    <span>Tracked amount</span>
                    <b>
                      {result.allocations[e.id]?.unavailable
                        ? 'Unknown'
                        : result.allocations[e.id]
                          ? formatAmount(result.allocations[e.id].amount, e.asset.decimals) +
                            ' ' +
                            e.asset.symbol
                          : 'Not in this step'}
                    </b>
                  </div>
                  <div>
                    <span>Status</span>
                    <b>{result.allocations[e.id]?.status ?? 'Observed'}</b>
                  </div>
                  <div>
                    <span>Current valuation</span>
                    <b>{money(s, e, true)}</b>
                  </div>
                </div>
                {!readonly && (
                  <button className="primary full" onClick={() => onRoot(e)}>
                    <Waypoints size={15} />
                    Trace from this transfer
                  </button>
                )}
                <a
                  className="text-link"
                  href={explorer(e.signature)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open on Solscan <ExternalLink size={13} />
                </a>
              </>
            ) : action ? (
              <>
                <div className="protocol-card">
                  <Layers size={25} />
                  <h3>{action.instruction}</h3>
                  <p>
                    {action.kind === 'bridge'
                      ? 'Bridge exit observed on Solana'
                      : action.swap
                        ? 'Swap boundary reconstructed'
                        : 'Program instruction decoded'}
                  </p>
                </div>
                {action.bridge && (
                  <div className="notice">
                    <b>{action.bridge.mode}</b>
                    <p>Solana → {bridgeDestination(action).name}</p>
                    {bridgeDestination(action).source && (
                      <a href={bridgeDestination(action).source} target="_blank" rel="noreferrer">
                        Protocol network IDs · {bridgeDestination(action).id ?? 'unknown'}
                      </a>
                    )}
                    <p>Recipient: {action.bridge.recipient ?? 'Not available'}</p>
                    <p>
                      Solana execution recorded.{' '}
                      {action.protocol === 'deBridge DLN'
                        ? 'Check the destination receipt separately.'
                        : 'Destination receipt lookup is unavailable for this bridge.'}
                    </p>
                    {!readonly && action.protocol === 'deBridge DLN' && (
                      <BridgeReceipt key={action.id} action={action} traceId={s.id} />
                    )}
                  </div>
                )}
                <pre>{JSON.stringify(action.args, null, 2)}</pre>
              </>
            ) : tx ? (
              <p>
                {tx.failed ? 'Failed transaction' : 'Recorded transaction'} · slot {tx.slot}{' '}
                <CopyValue value={tx.signature} />
              </p>
            ) : (
              <>
                <CopyValue value={selection} />
                <ParticipantLabel s={s} address={selection} />
                {!readonly && (
                  <button
                    className="secondary full"
                    aria-label="Hide account from view"
                    aria-keyshortcuts="Delete"
                    title="Hide this account on the map (Delete)"
                    onClick={() => onHide(selection)}
                  >
                    <EyeOff size={15} /> Hide account from view <kbd>Delete</kbd>
                  </button>
                )}
                {incident && (
                  <div className="notice">
                    <b>{incident.name}</b>
                    <p>
                      {incident.role} · {incident.date}
                    </p>
                    <a href={incident.source} target="_blank" rel="noreferrer">
                      {incident.publisher} address report
                    </a>
                    {incident.advisory && (
                      <>
                        {' '}
                        ·{' '}
                        <a href={incident.advisory} target="_blank" rel="noreferrer">
                          Incident advisory
                        </a>
                      </>
                    )}
                  </div>
                )}
                <p className="muted">
                  {label
                    ? labelRole(label)
                    : incident
                      ? 'Documented incident address'
                      : swapEvidence?.length
                        ? 'Observed in decoded swaps'
                        : addressWarnings(selection, s.addressWarnings).length
                          ? 'Account ownership unknown'
                          : 'Unlabelled account'}
                </p>
                {swapEvidence?.map((x) => (
                  <p key={x.protocol + x.role}>
                    <a
                      href={'https://solscan.io/tx/' + x.signature}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {x.protocol} · {x.role} · Instruction {x.path} ↗
                    </a>
                  </p>
                ))}
                <h3>Attributed balance at this step</h3>
                {balances.length ? (
                  balances.map((b, i) => (
                    <div className="balance-row" key={i}>
                      <b>
                        {formatAmount(b.tracked, b.asset.decimals)} {b.asset.symbol}
                      </b>
                      <span>{b.uncertain ? 'Uncertain' : 'Calculated'}</span>
                    </div>
                  ))
                ) : (
                  <p className="muted">No attributed balance at this step.</p>
                )}
                <h3>Earliest SOL funding</h3>
                <p className="muted">
                  For a specific asset, select a transfer on the map and choose Trace back.
                </p>
                {s.funding
                  ?.filter((f) => f.address === selection)
                  .map((f) => (
                    <div className="notice" key={f.address}>
                      <b>
                        {f.event
                          ? formatAmount(f.event.amount, 9) + ' SOL from ' + short(f.event.source)
                          : 'No incoming SOL funding found in the transactions checked'}
                      </b>
                      <p>
                        {f.event?.time
                          ? new Date(f.event.time * 1000).toLocaleString() + ' · '
                          : ''}
                        {f.scanned} transactions scanned
                      </p>
                      <p>
                        {f.complete
                          ? 'Oldest-first scan reached the first decoded funding or the end of history.'
                          : f.cursor
                            ? 'Partial search. Continue from the next transaction.'
                            : 'This older scan has no saved position. Restart once to enable continuation.'}
                      </p>
                      {f.event && (
                        <a href={explorer(f.event.signature)} target="_blank" rel="noreferrer">
                          View source transaction
                        </a>
                      )}
                    </div>
                  ))}
                {!readonly &&
                  !s.funding?.some((f) => f.address === selection && f.complete && f.event) && (
                    <button
                      className="secondary full"
                      disabled={historyControls.disabled}
                      onClick={() => onFunding(selection)}
                    >
                      {s.funding?.some((f) => f.address === selection && f.cursor)
                        ? 'Continue SOL search'
                        : 'Look up earliest SOL funding'}
                    </button>
                  )}
                <h3>First in loaded interval</h3>
                {(() => {
                  const first = loaded.find(
                    (e) =>
                      e.kind === 'transfer' &&
                      e.asset.mint === 'SOL' &&
                      (e.targetOwner ?? e.target) === selection,
                  );
                  return first ? (
                    <button className="funding" onClick={() => showMovement(first)}>
                      {short(first.source)}
                      <span>
                        {first.time
                          ? new Date(first.time * 1000).toLocaleString()
                          : 'Time unavailable'}
                      </span>
                    </button>
                  ) : (
                    <p className="muted">No SOL funding found in the loaded interval.</p>
                  );
                })()}
                <p className="fine-print">
                  First observed within loaded history. This does not establish the first-ever
                  funding source.
                </p>
              </>
            )}
            {s.view.showGroups &&
              s.groups
                .filter(
                  (g) =>
                    g.addresses.includes(selection) || g.signatures.includes(e?.signature ?? ''),
                )
                .map((g) => (
                  <div className="notice" key={g.id}>
                    <b>Possible coordination · hypothesis</b>
                    <ul>
                      {g.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                    <p>Does not establish bundle membership or common ownership.</p>
                  </div>
                ))}
          </>
        )}
        {tab === 'Timeline' && (
          <MovementTimeline
            loaded={loaded}
            mapped={mapped}
            selection={selection}
            reveal={showMovement}
            readonly={readonly}
          />
        )}
        {tab === 'Sources & raw' && (
          <>
            {tx ? (
              <>
                <span className="status-pill">
                  {tx.failed ? 'Execution failed' : 'Execution succeeded'}
                </span>
                <h3>Transaction signature</h3>
                <CopyValue value={tx.signature} />
                <NoncePanel tx={tx} expanded />
                <div className="facts">
                  <div>
                    <span>Slot / position</span>
                    <b>
                      {tx.slot} / {tx.index ?? 'unknown'}
                    </b>
                  </div>
                  <div>
                    <span>Version</span>
                    <b>{tx.version}</b>
                  </div>
                  <div>
                    <span>Network fee</span>
                    <b>{formatAmount(tx.fee, 9, 9)} SOL</b>
                  </div>
                  <div>
                    <span>Priority fee (included)</span>
                    <b>
                      {tx.priorityFee !== null
                        ? formatAmount(tx.priorityFee, 9, 9) + ' SOL'
                        : 'Not derivable'}
                    </b>
                  </div>
                  <div>
                    <span>Compute units</span>
                    <b>{tx.computeUnits?.toLocaleString() ?? 'Not recorded'}</b>
                  </div>
                  <div>
                    <span>Source</span>
                    <b>{tx.source}</b>
                  </div>
                </div>
                <h3>Evidence hash</h3>
                <p className="hash">{tx.hash}</p>
                <p className="fine-print">
                  Content integrity of the captured response. Labels and allocation models are
                  separate interpretations.
                </p>
                {tx.warnings.map((w, i) => (
                  <p className="notice" key={i}>
                    {w}
                  </p>
                ))}
                <h3>Decoded actions</h3>
                {tx.actions.map((a) => (
                  <button key={a.id} className="action-row" onClick={() => onSelect(a.id)}>
                    <span>{a.protocol}</span>
                    <small>{a.instruction}</small>
                    <ChevronRight size={14} />
                  </button>
                ))}
                {e && <pre>{JSON.stringify(e, null, 2)}</pre>}
                {!readonly && (
                  <button
                    className="secondary full"
                    onClick={() =>
                      api('/raw/' + tx.signature + '?hash=' + (tx.evidenceId ?? tx.hash))
                        .then(setRaw)
                        .catch((err) => setRawError(err.message))
                    }
                  >
                    Load original RPC response
                  </button>
                )}
                {rawError && <p className="error-inline">{rawError}</p>}
                {raw && <pre>{JSON.stringify(raw, null, 2)}</pre>}
              </>
            ) : (
              <>
                {s.coverage
                  .filter((c) => c.address === selection)
                  .map((c, i) => (
                    <div key={i}>
                      <h3>History coverage</h3>
                      <p>{c.reason}</p>
                      <pre>{JSON.stringify(c, null, 2)}</pre>
                    </div>
                  ))}
                <p className="muted">
                  Select a transfer to inspect its transaction and instruction evidence.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

export function App() {
  const sourceSearch = useSourceSearch();
  const compact = useCompactLayout();
  const [caseTools, setCaseTools] = useState<HTMLDivElement | null>(null);
  const [mapTools, setMapTools] = useState<HTMLDivElement | null>(null);
  const [mapDetail, setMapDetail] = useState<HTMLDivElement | null>(null);
  const [mapDock, setMapDock] = useState<HTMLDivElement | null>(null);
  const path = location.pathname,
    shareToken = path.startsWith('/share/') ? path.split('/')[2] : null,
    renderToken = path.startsWith('/render/') ? path.split('/')[2] : null,
    readonly = !!(shareToken || renderToken);
  const [health, setHealth] = useState<any>(null),
    [authorized, setAuthorized] = useState(readonly),
    [password, setPassword] = useState('');
  const [s, setS] = useState<Snapshot | null>(null),
    [query, setQuery] = useState(() => new URLSearchParams(location.search).get('tx') ?? ''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [taskStatusError, setTaskStatusError] = useState(''),
    [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false),
    [linkSeeds, setLinkSeeds] = useState<string[]>([]),
    [trash, setTrash] = useState(false),
    [saving, setSaving] = useState(false);
  const undoStack = useRef<Snapshot['view'][]>([]),
    redoStack = useRef<Snapshot['view'][]>([]);
  const [boardVersion, touchBoard] = useState(0);
  const pendingDownload = useRef(new Set<string>());
  useEffect(() => {
    setEditing(false);
    undoStack.current = [];
    redoStack.current = [];
  }, [s?.id]);
  const [revealMovement, setRevealMovement] = useState<{ id: string }>();
  const [lastHide, setLastHide] = useState<{ caseId: string; item: HiddenItem; message: string }>();
  const hiddenCount = s ? s.view.hidden.length + (s.view.hiddenTransactions?.length ?? 0) : 0;
  const [highlightCategory, setHighlightCategory] = useState<MapSignalKind>();
  const [previewMovement, setPreviewMovement] = useState<Event | null>(null);
  const [selection, setSelection] = useState(''),
    [modal, setModal] = useState(''),
    [recent, setRecent] = useState<any[]>([]),
    [jobs, setJobs] = useState<any[]>([]),
    [dismissedJob, setDismissedJob] = useState<string>(),
    [shares, setShares] = useState<any[]>([]),
    [revisions, setRevisions] = useState<any[]>([]);
  const [step, setStep] = useState(0),
    [progress, setProgress] = useState(0),
    [playing, setPlaying] = useState(false),
    [replayOpen, setReplayOpen] = useState(false),
    [speed, setSpeed] = useState(1),
    [follow, setFollow] = useState(false),
    [theme, setTheme] = useState<'dark' | 'light'>(
      (localStorage.getItem('stria-theme') as any) ||
        (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
    );
  const [root, setRoot] = useState<Event | null>(null),
    [rootAmount, setRootAmount] = useState(''),
    [expandAddress, setExpandAddress] = useState(''),
    [followEventId, setFollowEventId] = useState(''),
    [depth, setDepth] = useState(defaultTraceDepth),
    [windowDays, setWindowDays] = useState(7),
    [comment, setComment] = useState(''),
    [noteType, setNoteType] = useState('Observation'),
    [requestedFormat, setFormat] = useState('auto'),
    [dirty, setDirty] = useState(false),
    [nodeSearch, setNodeSearch] = useState('');
  const [labelName, setLabelName] = useState(''),
    [labelSource, setLabelSource] = useState(''),
    [labelCategory, setLabelCategory] = useState('wallet');
  const upload = useRef<HTMLInputElement>(null),
    events = s ? eventList(s) : [];
  const [motion, setMotion] = useState(
    () => !matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [wallet, setWallet] = useState<{
    addressWarnings?: WarningIndex;
    accountNames?: Record<string, string>;
    address: string;
    toSlot: number;
    cursor?: string;
    coverage: string;
    transactions: {
      signature: string;
      slot: number;
      time: number | null;
      failed: boolean;
      nonce?: NonNullable<Snapshot['transactions'][number]['nonce']>[number];
      movements: {
        source: string;
        target: string;
        amount: string;
        mint: string;
        fill?: import('../../../packages/core/execution-price').Fill;
        gecko?: import('../../../packages/core/types').Asset['gecko'];
        symbol: string;
        decimals: number;
      }[];
      poolActivity?: string[];
      protocols: string[];
    }[];
  } | null>(null);
  const replayPosition = useRef({ step, progress });
  replayPosition.current = { step, progress };
  const toggleReplay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (!events.length) return;
    setMotion(true); // Explicit playback is a user request for motion.
    const position = replayPosition.current;
    if (position.step >= events.length - 1 && position.progress >= 1) {
      setStep(0);
      setProgress(0);
    } else if (position.progress >= 1) setProgress(0);
    setReplayOpen(true);
    setPlaying(true);
  };
  useEffect(() => {
    setReplayOpen(false);
    setPlaying(false);
  }, [s?.id]);
  const [opening, setOpening] = useState<OpeningState | null>(() => {
    const id = shareToken || (!readonly && new URLSearchParams(location.search).get('trace'));
    return id ? { id, loaded: 0 } : null;
  });
  const openingRequest = useRef<AbortController | null>(null);
  const openingChoice = useRef<{ id: string; inspect: boolean } | null>(null);
  const unfinished = useRef<{
    preview: CaseOpening;
    transactions: Snapshot['transactions'];
  } | null>(null);
  const reload = useCallback(
    async (id: string, retry = false) => {
      const marketStage = history.state?.marketStage;
      openingRequest.current?.abort();
      if (!retry) {
        unfinished.current = null;
        openingChoice.current = null;
      }
      const controller = new AbortController();
      openingRequest.current = controller;
      const { signal } = controller;
      setModal('');
      setPlaying(false);
      setOpening({
        id,
        preview: unfinished.current?.preview,
        loaded: unfinished.current?.transactions.length ?? 0,
      });
      try {
        const staged = unfinished.current ?? {
          preview: await api<CaseOpening>(
            (shareToken ? '/public/' : '/traces/') + encodeURIComponent(id) + '/opening',
            { signal },
          ),
          transactions: [],
        };
        signal.throwIfAborted();
        unfinished.current = staged;
        const show = (loaded: number) => {
          if (!signal.aborted) setOpening({ id, preview: staged.preview, loaded });
        };
        show(staged.transactions.length);
        const snapshot = await readJournal(
          staged.preview,
          staged.transactions,
          signal,
          show,
          shareToken,
        );
        if (snapshot.rootEventId && staged.preview.scope === 'Saved path') {
          // The route and its inspector use these ledgers. Keep the opening map interactive
          // between models and reuse the results when the complete investigation mounts.
          for (const model of ['LIFO', 'FIFO', 'HAIRCUT'] as const) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            signal.throwIfAborted();
            modelResult(snapshot, model);
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        signal.throwIfAborted();
        setS(snapshot);
        const choice = openingChoice.current;
        const chosenId = choice?.id;
        const chosenIndex = chosenId ? eventList(snapshot).findIndex((e) => e.id === chosenId) : -1;
        setProgress(1);
        const reopenSwap = !choice ? savedExecution(snapshot, marketStage) : undefined;
        if (reopenSwap) {
          setSaleView({ id: snapshot.id, open: false });
          setPoolView({ id: snapshot.id, open: false });
        }
        const swapOutput = reopenSwap?.output;
        const start = swapOutput
          ? eventList(snapshot).findIndex((e) => e.id === swapOutput)
          : chosenIndex;
        const reveal = chosenId ?? swapOutput;
        setStep(start >= 0 ? start : initialEvidenceStep(snapshot));
        setRevealMovement(reveal && start >= 0 ? { id: reveal } : undefined);
        setSelection(
          chosenId && chosenIndex >= 0 && choice.inspect
            ? chosenId
            : (reopenSwap?.id ?? standaloneActivity(snapshot)?.signature ?? ''),
        );
        setDirty(false);
        if (!shareToken) history.replaceState({}, '', '/?trace=' + id);
        unfinished.current = null;
        setOpening(null);
        return true;
      } catch (e) {
        if (!signal.aborted) {
          if (shareToken && (e as { status?: number }).status === 404) {
            unfinished.current = null;
            setOpening({ id, loaded: 0, error: (e as Error).message });
          } else {
            setOpening(
              (state) =>
                state && {
                  ...state,
                  error:
                    !shareToken && !state.preview && (e as { status?: number }).status === 404
                      ? 'This map is unavailable in this workspace. Private investigation links open in the original workspace. Ask the owner for a read-only link from Share / export, or open the transaction by signature.'
                      : (e as Error).message,
                },
            );
          }
        }
        return false;
      }
    },
    [shareToken],
  );
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  const checkSession = useCallback(() => {
    return api('/health')
      .then(async (h) => {
        setHealth(h);
        if (readonly) return;
        if (h.sessionActive) setAuthorized(true);
        else if (!h.passwordRequired) {
          await post('/session');
          setAuthorized(true);
        }
      })
      .catch((e) => {
        setError(e.message);
        if (!readonly) setOpening((state) => state && { ...state, error: e.message });
      });
  }, []);
  useEffect(() => {
    void checkSession();
  }, [checkSession]);
  useEffect(() => {
    if (shareToken) {
      void reload(shareToken);
      return () => openingRequest.current?.abort();
    }
    if (renderToken)
      api<Snapshot>('/render/' + renderToken)
        .then((d) => {
          setS(d);
          setTheme(d.view.theme);
        })
        .catch((e) => setError(e.message));
  }, [shareToken, renderToken, reload]);
  useEffect(() => {
    if (!authorized || readonly) return;
    const id = new URLSearchParams(location.search).get('trace');
    if (id) void reload(id);
    return () => openingRequest.current?.abort();
  }, [authorized]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('stria-theme', theme);
  }, [theme]);
  const openSaved = (id: string) => reload(id);
  const draft = useRef({ s, dirty });
  draft.current = { s, dirty };
  const [syncingTrace, setSyncingTrace] = useState(false);
  useEffect(() => {
    setTaskStatusError('');
    if (!s || readonly) return;
    const traceId = s.id;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const seen = new Map<string, string>();
    const poll = async () => {
      try {
        const data = await api('/traces/' + traceId + '/jobs');
        if (closed) return;
        for (const j of data)
          if (j.state === 'failed' && seen.has(j.id) && seen.get(j.id) !== 'failed')
            track('job', 1);
        const changed = data.filter(
          (j: any) =>
            j.kind === 'trace' &&
            !['queued', 'running'].includes(j.state) &&
            seen.get(j.id) !== j.state,
        );
        if (changed.length) {
          setSyncingTrace(true);
          const preview = await api<CaseOpening>('/traces/' + traceId + '/opening', {
            signal: controller.signal,
          });
          const latest = draft.current.s;
          const next =
            latest?.id === traceId && preview.revision > latest.revision
              ? await readJournal(preview, [], controller.signal)
              : null;
          if (closed) return;
          const local = draft.current;
          if (next && local.s?.id === traceId && next.revision > local.s.revision) {
            const merged = local.dirty
              ? { ...next, title: local.s.title, view: local.s.view }
              : next;
            setS(merged);
            setStep(
              Math.max(
                0,
                eventList(merged).findIndex((e) => e.id === merged.rootEventId),
              ),
            );
            setProgress(0);
            setPlaying(false);
          }
        }
        if (!closed) {
          setTaskStatusError('');
          setJobs(data);
          data.forEach((j: any) => seen.set(j.id, j.state));
        }
      } catch (e) {
        if (!closed)
          setTaskStatusError(
            'Task update unavailable (' +
              ((e as Error)?.message || 'connection interrupted') +
              '). Retrying automatically.',
          );
      } finally {
        if (!closed) {
          setSyncingTrace(false);
          timer = setTimeout(poll, 2000);
        }
      }
    };
    setJobs([]);
    void poll();
    return () => {
      closed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [s?.id]);
  useEffect(() => {
    if (!playing || !events.length) return;
    let previous = performance.now(),
      frame: number;
    let position = replayPosition.current.step + replayPosition.current.progress;
    const tick = (now: number) => {
      position = Math.min(events.length, position + ((now - previous) / 2000) * speed);
      previous = now;
      setStep(Math.min(events.length - 1, Math.floor(position)));
      setProgress(position >= events.length ? 1 : position % 1);
      if (position >= events.length) {
        setPlaying(false);
        setReplayOpen(false);
      } else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, events.length]);
  useEffect(() => {
    if (modal) setPlaying(false);
  }, [modal]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        modal ||
        (e.target as HTMLElement).closest(
          'input, textarea, select, button, a, [contenteditable=true]',
        )
      )
        return;
      if (e.code === 'Space' && s) {
        e.preventDefault();
        toggleReplay();
      }
      if (e.key === 'ArrowRight' && events.length) {
        e.preventDefault();
        setPlaying(false);
        setStep((i) => Math.min(events.length - 1, i + 1));
        setProgress(0);
      }
      if (e.key === 'ArrowLeft' && events.length) {
        e.preventDefault();
        setPlaying(false);
        setStep((i) => Math.max(0, i - 1));
        setProgress(0);
      }
      if (e.key === 'Escape') {
        setModal('');
        setSelection('');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [s, events.length, modal, playing, step]);
  useEffect(() => {
    if (!renderToken || !s) return;
    (window as any).striaSeek = async (t: number) => {
      const x = Math.max(0, Math.min(1, t)) * events.length;
      flushSync(() => {
        setStep(Math.max(0, Math.min(events.length - 1, Math.floor(x))));
        setProgress(t === 1 ? 1 : x % 1);
      });
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    };
    return () => {
      delete (window as any).striaSeek;
    };
  }, [renderToken, s, events.length]);
  const select = useCallback((id: string) => setSelection(id), []);
  const expand = useCallback(
    (address: string) => {
      setFollowEventId('');
      setExpandAddress(address);
      setDepth(defaultTraceDepth);
      setWindowDays(s?.days ?? 7);
      setModal('trace');
    },
    [s?.days],
  );
  const noteTools = useRef<NoteTools>(null);
  function addMapNote() {
    setPlaying(false);
    setModal('');
    noteTools.current?.add(previewMovement?.id || selection || undefined);
  }
  const manual = useCallback(() => setFollow(false), []);
  async function save(p: Record<string, unknown> = {}) {
    if (!s) throw new Error('Open an investigation');
    if (saving) throw new Error('Saving the map. Try again when saving completes.');
    if (jobs.some((j) => j.kind === 'trace' && ['queued', 'running'].includes(j.state)))
      throw new Error('Wait for tracing to finish before saving. Your local edits are retained.');
    const { snapshot: latest } = await api<{ snapshot: Snapshot }>('/traces/' + s.id);
    const next =
      !dirty && !Object.keys(p).length
        ? latest
        : await api<Snapshot>('/traces/' + s.id, {
            method: 'PATCH',
            body: JSON.stringify({
              revision: dirty ? s.revision : latest.revision,
              ...(dirty
                ? {
                    title: s.title,
                    view: {
                      ...s.view,
                      dust: ('0' + s.view.dust).replace(/^0+(?=\d)/, '').replace(/\.$/, ''),
                    },
                  }
                : {}),
              ...p,
            }),
          });
    setS(next);
    setDirty(false);
    return next;
  }
  const setView = (p: Partial<Snapshot['view']>) => {
    setS((v) =>
      v
        ? {
            ...v,
            view: {
              ...v.view,
              ...(p.focusEvents ? { connectionPath: undefined, showFocusContext: false } : {}),
              ...p,
            },
          }
        : null,
    );
    if (
      Object.keys(p).some((k) =>
        [
          'showContext',
          'showFocusContext',
          'focusEvents',
          'hidden',
          'hiddenTransactions',
          'asset',
          'dust',
          'aggregateHours',
          'hideTips',
          'showFees',
        ].includes(k),
      )
    ) {
      const index =
        (p.hidden !== undefined ||
          p.hiddenTransactions !== undefined ||
          p.showContext !== undefined ||
          p.showFocusContext !== undefined ||
          p.showFees !== undefined ||
          p.hideTips !== undefined) &&
        s &&
        events[step]
          ? eventList({ ...s, view: { ...s.view, ...p } }).findIndex(
              (e) => e.id === events[step].id,
            )
          : -1;
      setStep(Math.max(0, index));
      setProgress(index >= 0 ? 1 : 0);
      setPlaying(false);
    }
    if (!readonly) setDirty(true);
  };
  function boardChange(p: Partial<Snapshot['view']>) {
    if (!s || readonly) return;
    undoStack.current = [...undoStack.current.slice(-39), s.view];
    redoStack.current = [];
    setView(p);
    touchBoard((v) => v + 1);
  }
  function revealTransfer(event: Event, relatedIds: string[] = [], base?: Snapshot) {
    const current = base ?? s;
    if (!current || !s || current.id !== s.id) return;
    const existingIndex =
      !base && !relatedIds.length ? events.findIndex((e) => e.id === event.id) : -1;
    if (existingIndex >= 0) {
      focusMovement(event.id, existingIndex);
      return;
    }
    const ids = new Set([event.id, ...relatedIds]);
    const requested = current.transactions.flatMap((t) => t.events.filter((e) => ids.has(e.id)));
    const restored = revealPatch(current.view, requested);
    const view = { ...current.view, ...restored };
    const visible = new Set(eventList({ ...current, view }).map((e) => e.id));
    const extra = requested.filter((e) => !visible.has(e.id)).map((e) => e.id);
    const patch = {
      ...restored,
      ...(extra.length
        ? { pinnedEvents: [...new Set([...(view.pinnedEvents ?? []), ...extra])] }
        : {}),
    };
    const shown = eventList({ ...current, view: { ...view, ...patch } });
    const index = shown.findIndex((e) => e.id === event.id);
    if (index < 0) {
      setError('This movement cannot be drawn with the current map settings.');
      return;
    }
    if (base) setS(base);
    if (
      extra.length ||
      restored.hidden.length !== s.view.hidden.length ||
      restored.hiddenTransactions.length !== (s.view.hiddenTransactions?.length ?? 0)
    ) {
      if (readonly) setView(patch);
      else boardChange(patch);
    }
    focusMovement(event.id, index);
  }
  function focusMovement(id: string, index: number) {
    setPlaying(false);
    setStep(index);
    setProgress(1);
    setRevealMovement({ id });
    setSelection(id);
  }
  function undoBoard(redo = false) {
    const stack = redo ? redoStack : undoStack,
      other = redo ? undoStack : redoStack;
    const view = stack.current.pop();
    if (!s || !view) return;
    other.current.push(s.view);
    const next = { ...s, view };
    if (view.hidden !== s.view.hidden || view.hiddenTransactions !== s.view.hiddenTransactions) {
      const index = eventList(next).findIndex((e) => e.id === events[step]?.id);
      setStep(Math.max(0, index));
      setPlaying(false);
      setSelection('');
    }
    setS(next);
    setDirty(true);
    touchBoard((v) => v + 1);
  }
  useEffect(() => {
    if (!editing) return;
    const handle = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z' &&
        !(e.target as HTMLElement).closest('textarea,input,[contenteditable]')
      ) {
        e.preventDefault();
        undoBoard(e.shiftKey);
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [editing, s]);
  useEffect(() => {
    if (
      !boardVersion ||
      !dirty ||
      !s ||
      readonly ||
      busy ||
      saving ||
      jobs.some((j) => j.kind === 'trace' && ['queued', 'running'].includes(j.state))
    )
      return;
    const local = s;
    const timer = setTimeout(async () => {
      setSaving(true);
      try {
        const next = await api<Pick<Snapshot, 'revision' | 'savedAt' | 'comments'>>(
          '/traces/' + local.id + '?receipt=1',
          {
            method: 'PATCH',
            body: JSON.stringify({
              revision: local.revision,
              title: local.title,
              view: local.view,
            }),
          },
        );
        if (draft.current.s?.id === local.id) {
          if (draft.current.s === local) {
            setS({ ...local, ...next });
            setDirty(false);
            touchBoard(0);
          } else
            setS((v) =>
              v && v.id === local.id ? { ...v, revision: next.revision, savedAt: next.savedAt } : v,
            );
        }
      } catch (e) {
        setError(String(e));
        touchBoard(0);
      } finally {
        setSaving(false);
      }
    }, 750);
    return () => clearTimeout(timer);
  }, [
    s,
    dirty,
    boardVersion,
    busy,
    saving,
    readonly,
    jobs.some((j) => j.kind === 'trace' && ['queued', 'running'].includes(j.state)),
  ]);
  function downloadArtifact(id: string) {
    const a = document.createElement('a');
    a.href = '/api/artifacts/' + id;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  useEffect(() => {
    for (const j of jobs)
      if (j.artifact && pendingDownload.current.delete(j.id)) downloadArtifact(j.artifact);
  }, [jobs]);
  async function png() {
    if (!s) return;
    const saved = dirty ? await save() : s;
    const j = await post('/traces/' + saved.id + '/export', {
      format: 'png',
      revision: saved.revision,
      width: 1600,
      height: 900,
    });
    pendingDownload.current.add(j.id);
    setJobs(await api('/traces/' + saved.id + '/jobs'));
    setMessage('Preparing PNG…');
  }
  const findLinks = (addresses: string[] = []) => {
    setLinkSeeds(addresses);
    setModal('connections');
  };
  function hideItem(item: HiddenItem) {
    if (!s || readonly) return;
    const { kind, id } = item;
    boardChange(
      kind === 'account'
        ? { hidden: [...new Set([...s.view.hidden, id])] }
        : { hiddenTransactions: [...new Set([...(s.view.hiddenTransactions ?? []), id])] },
    );
    const message = short(id) + ' hidden from this map.';
    setLastHide({ caseId: s.id, item, message });
    setMessage(message);
    setSelection('');
  }
  const hideTransaction = (id: string) => hideItem({ kind: 'transaction', id });
  const hideAccount = (id: string) => hideItem({ kind: 'account', id });
  function restoreHidden(item?: HiddenItem) {
    if (!s || readonly) return;
    const patch = restorePatch(s.view, item);
    const base = { ...s, view: { ...s.view, ...patch } };
    setModal('');
    setSelection('');
    setLastHide(undefined);
    setMessage('');
    if (!item) {
      boardChange(patch);
      return;
    }
    const matches = (e: Event) =>
      item.kind === 'transaction' ? e.signature === item.id : endpoints(e).includes(item.id);
    const index = eventList(base).findIndex(matches);
    if (index >= 0) {
      boardChange(patch);
      setStep(index);
      setProgress(1);
      setPlaying(false);
      setRevealMovement({ id: eventList(base)[index].id });
      return;
    }
    // A changed filter may mask every matching transfer. Reveal just one eligible
    // movement, respecting any other account or transaction the investigator hid.
    const allowed = allowedOnMap(base.view);
    const candidate = allGraphEvents(base).filter((e) => matches(e) && allowed(e));
    const event = candidate.find((e) => e.kind === 'transfer') ?? candidate[0];
    if (event) {
      revealTransfer(event, undefined, base);
      if (compact) setSelection('');
      return;
    }
    boardChange(patch);
    setMessage(
      'Restored. No linked movement is visible. Check other hidden items, fee settings or the loaded history.',
    );
  }
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseFit, fitSources] = useState(0);
  const pauseReverse = useRef(false);
  const [checking, setChecking] = useState(false);
  function checkSources(includeReceipts = false) {
    if (!s || readonly || busy || saving || checking) return;
    setChecking(true);
    void run(async () => {
      let current = dirty ? await save() : s;
      for (let i = 0; i < 9; i++) {
        const patch = await post<
          Pick<Snapshot, 'revision' | 'savedAt'> & {
            ledgers: NonNullable<Snapshot['view']['reverseLedgers']>;
            extra?: Pick<Snapshot, 'transactions' | 'prices' | 'labels'> & {
              trace: Snapshot['view']['reverseTrace'];
              pins: string[];
            };
          }
        >('/traces/' + current.id + '/reverse-amounts', {
          revision: current.revision,
          includeReceipts: includeReceipts && i === 0,
        });
        const local = draft.current.s;
        if (!local || local.id !== current.id) return;
        if (local.revision !== current.revision)
          throw Error('Map changed. Reload to continue checking.');
        current = {
          ...local,
          revision: patch.revision,
          savedAt: patch.savedAt,
          ...(patch.extra && {
            transactions: [...local.transactions, ...patch.extra.transactions],
            prices: patch.extra.prices,
            labels: patch.extra.labels,
          }),
          view: {
            ...local.view,
            reverseLedgers: patch.ledgers,
            ...(patch.extra && {
              reverseTrace: patch.extra.trace,
              pinnedEvents: [...new Set([...(local.view.pinnedEvents ?? []), ...patch.extra.pins])],
            }),
          },
        };
        flushSync(() => {
          setS(current);
          if (patch.extra) {
            setStep(eventList(current).findIndex((e) => e.id === patch.extra!.trace?.start));
            fitSources((n) => n + 1);
          }
        });
        if (patch.ledgers.every((l) => l.done || l.error)) break;
      }
      setModal('contributions');
      setMessage('Source estimates saved. ≤ is an upper bound. ? means insufficient evidence.');
    }).finally(() => setChecking(false));
  }
  function traceBack(options?: ReverseOptions, older?: number) {
    if (!s || readonly || busy || saving) return;
    pauseReverse.current = false;
    setFollow(false);
    setReverseBusy(true);
    setPlaying(false);
    void run(async () => {
      let current = dirty ? await save() : s;
      for (let page = 0; page < 20; page++) {
        const patch = await post<
          Pick<Snapshot, 'revision' | 'savedAt' | 'view' | 'labels' | 'prices' | 'transactions'>
        >('/traces/' + current.id + '/reverse-step', {
          revision: current.revision,
          start: page === 0 ? options : undefined,
          older: page === 0 ? older : undefined,
        });
        const local = draft.current;
        if (!local.s || local.s.id !== current.id) return;
        if (local.s.revision !== current.revision)
          throw Error('Map changed during tracing. Reload the saved map to continue.');
        const view = local.dirty
          ? {
              ...local.s.view,
              reverseTrace: patch.view.reverseTrace,
              reverseLedgers: undefined,
              pinnedEvents: [
                ...new Set([
                  ...(local.s.view.pinnedEvents ?? []),
                  ...(patch.view.pinnedEvents ?? []),
                ]),
              ],
            }
          : patch.view;
        current = {
          ...local.s,
          ...patch,
          view,
          transactions: [...local.s.transactions, ...patch.transactions],
        };
        const trace = view.reverseTrace!;
        const index = eventList(current).findIndex((e) => e.id === trace.start);
        flushSync(() => {
          setS(current);
          if (index >= 0) {
            setStep(index);
            setProgress(1);
          }
        });
        if (!trace.pending.length || pauseReverse.current || page === 19) {
          fitSources((n) => n + 1);
          setMessage(
            trace.pending.length
              ? 'Progress saved. Continue reverse trace to resume.'
              : 'Reverse trace saved. Earlier receipts are possible sources.',
          );
          break;
        }
      }
    }).finally(() => setReverseBusy(false));
  }
  function updateSourceEvidence(request: string | { anchor: Event; credit: Event }) {
    if (!s) return;
    void run(async () => {
      setPlaying(false);
      const source = typeof request === 'string' ? null : request;
      const saved = dirty ? await save() : s;
      const detail = source
        ? {
            eventId: source.anchor.id,
            add: {
              id: source.credit.id,
              signature: source.credit.signature,
              amount: source.credit.amount,
              source: source.credit.source,
            },
          }
        : { address: request };
      const next = await post<Snapshot>(
        '/traces/' + saved.id + (source ? '/asset-sources' : '/funding'),
        { revision: saved.revision, ...detail },
      );
      const local = draft.current;
      if (local.s?.id !== saved.id || local.s.revision !== saved.revision) return;
      const merged = local.dirty
        ? { ...next, title: local.s.title, view: { ...local.s.view } }
        : next;
      if (local.dirty && source)
        merged.view.pinnedEvents = [
          ...new Set([...(merged.view.pinnedEvents ?? []), source.credit.id]),
        ];
      setS(merged);
      if (source) {
        const receipt = merged.transactions
          .find((t) => t.signature === source.credit.signature)
          ?.events.find((e) => e.id === source.credit.id);
        if (!receipt) throw new Error('The saved transaction is missing the selected receipt.');
        revealTransfer(receipt, [source.anchor.id], merged);
      }
    });
  }
  async function openTransaction(signature: string) {
    const next = await post<Snapshot>('/traces', { query: signature });
    setS(next);
    history.replaceState({}, '', `/?trace=${next.id}`);
    setStep(0);
    setProgress(0);
    setSelection('');
    setDirty(false);
    const transfers = allGraphEvents(next).filter((e) => e.kind === 'transfer');
    const execution = savedExecution(next);
    const activity = standaloneActivity(next);
    if (activity) {
      setSelection(activity.signature);
      setModal('');
      setProgress(1);
    } else if (execution) {
      setModal('');
      setSelection(execution.id);
      const output = execution.output;
      const index = eventList(next).findIndex((e) => e.id === output);
      setStep(index >= 0 ? index : initialEvidenceStep(next));
      setRevealMovement(index >= 0 ? { id: output } : undefined);
      setProgress(1);
      setSaleView({ id: next.id, open: false });
      setPoolView({ id: next.id, open: false });
    } else if (poolMovements(next.transactions).length || decodedSales(next.transactions).length)
      setModal('');
    else if (next.transactions[0]?.nonce?.some((n) => n.kind === 'withdraw')) {
      setModal('');
      setStep(initialEvidenceStep(next));
      setProgress(1);
    } else if (transfers.length === 1) chooseRoot(transfers[0]);
    else setModal('origin');
    setPlaying(false);
  }
  async function search() {
    await run(async () => {
      const parsed = parseSearch(query);
      if (parsed.kind === 'transaction') return openTransaction(parsed.value);
      await openWallet(parsed.value);
    });
  }
  const [picked, setPicked] = useState<string[]>([]);
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  async function openWallet(address: string, period?: { start: string; end: string }) {
    const next = await post<Snapshot>('/traces', { query: address, period });
    setS(next);
    setPlaying(false);
    setStep(Math.max(0, eventList(next).length - 1));
    setProgress(1);
    setSelection('');
    setDirty(false);
    setModal('');
    history.replaceState({}, '', '/?trace=' + next.id);
  }
  async function loadWalletPage(limit: number) {
    if (!s) return;
    const saved = dirty ? await save() : s;
    const next = await post<Snapshot>('/traces/' + s.id + '/older-wallet-activity', {
      revision: saved.revision,
      limit,
    });
    setS(next);
    setPlaying(false);
    setSelection('');
    setStep(Math.max(0, eventList(next).length - 1));
    setProgress(1);
    if (modal === 'wallet') setWallet(await api('/traces/' + s.id + '/wallet-history'));
  }
  function continuationView(trace: Snapshot) {
    return {
      ...trace.view,
      focusEvents: [],
      contextEventIds: [
        ...new Set([...(trace.view.contextEventIds ?? []), ...eventList(trace).map((e) => e.id)]),
      ],
    };
  }
  function chooseRoot(e: Event) {
    setRoot(e);
    setRootAmount(formatAmount(e.amount, e.asset.decimals, e.asset.decimals).replaceAll(',', ''));
    setModal('root');
  }
  const sales = useMemo(() => (s ? decodedSales(s.transactions) : []), [s?.transactions]);
  const alerts = useMemo(() => (s ? saleAlerts(s) : []), [s?.transactions, s?.coverage]);
  const [saleView, setSaleView] = useState<{ id: string; open: boolean }>();
  const showSales =
    !!s &&
    alerts.length > 0 &&
    (saleView?.id === s.id ? saleView.open : !s.rootEventId && !s.view.walletAddress);
  const poolItems = useMemo(() => poolMovements(s?.transactions ?? []), [s?.transactions]);
  const [poolView, setPoolView] = useState<{ id: string; open: boolean }>();
  const showPool =
    !!s &&
    poolItems.length > 0 &&
    (poolView?.id === s.id
      ? poolView.open
      : !s.view.walletAddress && s.transactions.length === 1 && !s.rootEventId);
  const followOrigins = useMemo(
    () =>
      modal === 'trace'
        ? events
            .filter(
              (event) =>
                event.kind === 'transfer' &&
                (event.targetOwner === expandAddress || event.target === expandAddress) &&
                BigInt(event.amount) > 0n,
            )
            .slice()
            .reverse()
        : [],
    [events, modal, s?.rootEventId, expandAddress],
  );
  const followOrigin =
    followOrigins.find((event) => event.id === followEventId) ??
    followOrigins.find((event) => event.id === selection) ??
    followOrigins[0];
  const useBranchOrigin =
    !!s &&
    (!s.rootEventId ||
      (followOrigins.length > 0 &&
        !followOrigins.some(
          (e) =>
            e.id === s.rootEventId || BigInt(fullResult(s).allocations[e.id]?.amount ?? '0') > 0n,
        )));
  const seedTx =
    useBranchOrigin &&
    followOrigin &&
    s?.transactions.find((t) => t.signature === followOrigin.signature);
  const seedSwap = (seedTx || undefined)?.actions.find((a) =>
    a.swap?.input.includes(followOrigin!.id),
  );
  const proceedsOwners = new Set(
    (seedTx || undefined)?.events
      .filter((e) => seedSwap?.swap?.output.includes(e.id))
      .map((e) => e.targetOwner ?? e.target),
  );
  const routed = useMemo(
    () =>
      modal === 'trace' && s && !useBranchOrigin
        ? swapProceedsAtAuthority(s, expandAddress, fullResult(s))
        : undefined,
    [modal, s, expandAddress, useBranchOrigin],
  );
  const proceedsAddress =
    routed?.owner ?? (proceedsOwners.size === 1 ? [...proceedsOwners][0] : undefined);
  const walletOverview = !!s?.view.walletAddress && !s.rootEventId && !s.view.focusEvents?.length;
  const walletFeeCount = useMemo(
    () => (walletOverview && s?.view.showFees ? events.filter((e) => e.kind === 'fee').length : 0),
    [events, walletOverview, s?.view.showFees],
  );
  const [walletPageSize, setWalletPageSize] = useState(20);
  const walletWindow = s ? walletWindowFor(s) : undefined;
  const originEvent = useMemo(
    () => s?.transactions.flatMap((t) => t.events).find((e) => e.id === s.rootEventId),
    [s?.transactions, s?.rootEventId],
  );
  const unknownPrices = useMemo(
    () =>
      walletOverview && s && s.view.minimumUsd
        ? walletTransfers(s).filter(
            (e) => usdValue(s, e) === null && !s.view.hiddenTransactions?.includes(e.signature),
          ).length
        : 0,
    [walletOverview, s],
  );
  const current = events[step],
    caption = previewMovement ?? current,
    activeJob = jobs.find((j) => ['queued', 'running'].includes(j.state)),
    latestJob = jobs[0];
  const selectedPath = useMemo(
    () =>
      s?.view.connectionPath?.length ? resolveConnectionPath(s, s.view.connectionPath) : undefined,
    [s],
  );
  const format =
    requestedFormat === 'auto' || (requestedFormat === 'path-html' && !selectedPath)
      ? selectedPath
        ? 'path-html'
        : 'html'
      : requestedFormat;
  function openExport() {
    setFormat('auto');
    setModal('export');
  }
  const htmlReport = format === 'html' || format === 'path-html';
  const reportEvent = format === 'path-html' ? selectedPath?.at(-1) : current;
  const historyControls: HistoryControls = {
    disabled: busy || syncingTrace || !!activeJob,
    onVerify: readonly
      ? undefined
      : (event, model) =>
          void run(async () => {
            if (!s) return;
            setPlaying(false);
            let revision = s.revision;
            for (let i = 0; i < 10; i++) {
              const { snapshot: next, coverage } = await post<{
                snapshot: Snapshot;
                coverage: Coverage;
              }>('/traces/' + s.id + '/verify-history', { revision, eventId: event.id, model });
              if (draft.current.s?.id !== s.id) return;
              setS((prev) =>
                prev?.id === s.id && prev.revision <= next.revision
                  ? { ...next, title: prev.title, view: prev.view }
                  : prev,
              );
              const index = eventList(next).findIndex((e) => e.id === (current?.id ?? event.id));
              if (index >= 0) setStep(index);
              else {
                setStep(0);
                setSelection(event.id);
              }
              revision = next.revision;
              if (coverage.status === 'complete') {
                setMessage('Wallet history verified. All three models recalculated.');
                return;
              }
              if (!coverage.cursor) {
                setMessage(coverage.reason);
                return;
              }
            }
            setMessage('History is still partial. Continue from the saved page.');
          }),
  };
  if (renderToken)
    return (
      <div className="render-stage">
        <div className="render-heading">
          <Logo />
          <div>
            <h2>{s?.title ?? 'Preparing replay'}</h2>
            <span>
              Solana · {s?.model} · revision {s?.revision}
            </span>
          </div>
        </div>
        {s && (
          <Graph
            snapshot={s}
            step={step}
            progress={progress}
            onSelect={() => {}}
            onExpand={() => {}}
            onPosition={() => {}}
            readonly
            follow={false}
            onManual={() => {}}
          />
        )}
        <div className="render-footer">
          <span>
            {current
              ? `${formatAmount(current.amount, current.asset.decimals, current.asset.decimals)} ${current.asset.symbol}`
              : ''}
          </span>
          <span>{current?.signature}</span>
          {s && current && selectedPath && (
            <CurrentPathLine s={s} event={current} path={selectedPath} />
          )}
          <b>stria</b>
        </div>
        {error && <p>{error}</p>}
      </div>
    );
  const workspace = (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Stria home">
          <Logo />
          <span>Stria</span>
        </a>

        <span className="network">
          <i />
          Solana Mainnet
        </span>
        <div className="top-actions">
          <IconButton
            label="Toggle theme"
            onClick={() => {
              const t = theme === 'dark' ? 'light' : 'dark';
              setTheme(t);
              if (s && !opening) setView({ theme: t });
            }}
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </IconButton>
          {!readonly && (
            <IconButton
              label="Saved investigations"
              disabled={!!opening}
              onClick={() =>
                run(async () => {
                  setRecent(await api('/traces'));
                  setModal('recent');
                })
              }
            >
              <FolderOpen size={18} />
            </IconButton>
          )}
          <IconButton
            label="Connection and decoder status"
            disabled={!!opening}
            onClick={() => setModal('status')}
          >
            <ShieldCheck size={18} />
          </IconButton>
        </div>
      </header>
      {(error || taskStatusError) &&
        !modal &&
        (!opening || (!authorized && health?.passwordRequired)) && (
          <div className="error-banner" role="alert">
            <AlertTriangle size={16} />
            <span>{error || taskStatusError}</span>
            <IconButton
              label="Dismiss error"
              onClick={() => (error ? setError('') : setTaskStatusError(''))}
            >
              <X size={16} />
            </IconButton>
          </div>
        )}
      {message && !modal && (
        <div className="toast" role="status">
          {message}
          {!readonly &&
            lastHide &&
            lastHide.caseId === s?.id &&
            lastHide.message === message &&
            (lastHide.item.kind === 'account'
              ? s.view.hidden
              : s.view.hiddenTransactions
            )?.includes(lastHide.item.id) && (
              <button className="undo-hide" onClick={() => restoreHidden(lastHide.item)}>
                Undo
              </button>
            )}
          <button onClick={() => setMessage('')} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      {opening && (authorized || !health?.passwordRequired) ? (
        <OpeningCase
          key={opening.id}
          state={opening}
          onChoose={(id) => {
            openingChoice.current = { id, inspect: true };
          }}
          onDismissChoice={() => {
            if (openingChoice.current) openingChoice.current.inspect = false;
          }}
          back={
            s
              ? () => {
                  openingRequest.current?.abort();
                  unfinished.current = null;
                  setOpening(null);
                }
              : !readonly
                ? () => location.assign('/')
                : undefined
          }
          retry={() => {
            setError('');
            if (authorized) void reload(opening.id, true);
            else {
              setOpening({ id: opening.id, loaded: 0 });
              void checkSession();
            }
          }}
        />
      ) : !authorized && !readonly && !health?.passwordRequired ? (
        <main className="welcome" aria-busy="true" />
      ) : !authorized && !readonly ? (
        <main className="login">
          <Logo />
          <h1>Open your workspace</h1>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await post('/session', { password });
                setAuthorized(true);
              });
            }}
          >
            <label htmlFor="password">Workspace password</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button className="primary" disabled={busy}>
              Sign in <ArrowRight size={16} />
            </button>
          </form>
        </main>
      ) : !s ? (
        <main className="welcome">
          <h1>New investigation</h1>
          <form
            className="search-box"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <div className="query-row">
              <Search size={19} aria-hidden="true" />
              <input
                id="query"
                aria-label="Solana wallet address or transaction signature"
                autoComplete="off"
                spellCheck={false}
                placeholder="Wallet address or transaction signature"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="query-actions">
              <button
                className="query-submit"
                type="submit"
                aria-label="Start investigation"
                disabled={busy || !query.trim()}
              >
                {busy ? 'Opening…' : 'Investigate'}
                {busy ? <LoaderCircle className="spin" size={15} /> : <ArrowRight size={15} />}
              </button>
            </div>
          </form>
          <button className="link" onClick={() => findLinks()}>
            Find connection
          </button>
          {busy && <p role="status">Opening investigation…</p>}
        </main>
      ) : (
        <>
          <div className="workspace-bar">
            <div className="trace-title">
              <span className="eyebrow">{readonly ? 'SHARED INVESTIGATION' : 'INVESTIGATION'}</span>
              {readonly ? (
                <h2>{s.title}</h2>
              ) : (
                <input
                  aria-label="Investigation title"
                  value={s.title}
                  onChange={(e) => {
                    setS({ ...s, title: e.target.value });
                    setDirty(true);
                  }}
                />
              )}
              {dirty && <span className="revision">Unsaved changes</span>}
            </div>
            {s.view.reverseTrace && (
              <button
                className="secondary reverse-status"
                onClick={() => {
                  const anchor = s.transactions
                    .flatMap((t) => t.events)
                    .find((e) => e.id === s.view.reverseTrace?.start);
                  if (anchor) revealTransfer(anchor);
                }}
              >
                {reverseBusy
                  ? 'Tracing…'
                  : s.view.reverseTrace.pending.length
                    ? 'Resume sources'
                    : 'Sources'}{' '}
                · {s.view.reverseTrace.steps.length}
              </button>
            )}
            {!!s.view.reverseLedgers?.length && (
              <button
                className="secondary reverse-status"
                onClick={() => setModal('contributions')}
              >
                Contributions
              </button>
            )}
            {hiddenCount > 0 && (
              <button
                className="hidden-trigger"
                aria-label={hiddenCount + ' hidden · View hidden accounts and transactions'}
                title="View hidden accounts and transactions"
                onClick={() => setModal('curate')}
              >
                <EyeOff size={16} /> {hiddenCount} <span>hidden</span>
              </button>
            )}
            <MapHighlightCommands
              snapshot={s}
              events={events}
              open={(kind) => {
                setHighlightCategory(kind);
                setModal('highlights');
              }}
            />
            {compact && (
              <button className="compact-tools-trigger" onClick={() => setModal('mapTools')}>
                <Settings2 size={17} /> Tools
              </button>
            )}
            <CompactSlot host={compact ? caseTools : undefined}>
              <div className="workspace-actions">
                {!walletOverview && !standaloneActivity(s) && (
                  <label className="model-control">
                    MODEL
                    <select
                      value={s.model}
                      disabled={readonly || !!activeJob}
                      onChange={(e) =>
                        run(async () => {
                          const next = await save({ model: e.target.value as Model });
                          const timeline = eventList(next);
                          const index = timeline.findIndex((event) => event.id === current?.id);
                          setStep(index < 0 ? 0 : index);
                          setProgress(1);
                          setPlaying(false);
                        })
                      }
                    >
                      <option>LIFO</option>
                      <option>FIFO</option>
                      <option value="HAIRCUT">Haircut</option>
                    </select>
                  </label>
                )}
                {!readonly && (
                  <>
                    {!standaloneActivity(s) && (
                      <button
                        className="primary"
                        disabled={busy || !!activeJob}
                        onClick={() => {
                          if (!s.rootEventId) {
                            setModal('origin');
                            return;
                          }
                          const origin = s.transactions
                            .flatMap((tx) => tx.events)
                            .find((e) => e.id === s.rootEventId);
                          const swap = s.transactions
                            .flatMap((t) => t.actions)
                            .find((a) => a.swap?.input.includes(origin?.id ?? ''));
                          setExpandAddress(
                            swap?.swap?.owner ?? origin?.targetOwner ?? origin?.target ?? '',
                          );
                          setWindowDays(s.days);
                          setDepth(defaultTraceDepth);
                          setModal('trace');
                        }}
                      >
                        <GitBranch size={15} />
                        Auto-trace
                      </button>
                    )}
                    <div className="case-actions">
                      <button aria-pressed={editing} onClick={() => setEditing(!editing)}>
                        {editing ? 'Finish editing' : 'Edit map'}
                      </button>
                      <button
                        className="connection-command"
                        disabled={saving}
                        onClick={() => findLinks()}
                      >
                        Find connection
                      </button>
                      <button onClick={openExport}>Export</button>
                      <button disabled={busy || saving || !!activeJob} onClick={() => run(png)}>
                        PNG
                      </button>
                    </div>
                    <IconButton
                      label="Save investigation"
                      onClick={() =>
                        run(async () => {
                          await save();
                          setMessage('Revision saved');
                        })
                      }
                      disabled={busy || saving || syncingTrace || activeJob?.kind === 'trace'}
                    >
                      <Save size={17} />
                    </IconButton>
                    <button
                      className="secondary"
                      disabled={busy || syncingTrace}
                      onClick={() =>
                        run(async () => {
                          if (activeJob?.kind === 'trace') {
                            openExport();
                            return;
                          }
                          await save();
                          setShares(await api('/traces/' + s.id + '/shares'));
                          setModal('share');
                        })
                      }
                    >
                      <Link2 size={15} />
                      Share
                    </button>
                  </>
                )}
              </div>
            </CompactSlot>
          </div>
          {originEvent && (
            <section className="wallet-scope" aria-label="Active attribution source">
              <button onClick={() => setModal('sourceHistory')}>
                Source ·{' '}
                {formatAmount(s.rootAmount, originEvent.asset.decimals, originEvent.asset.decimals)}{' '}
                {originEvent.asset.symbol} · {short(originEvent.signature, 8)}
              </button>
              {!!s.authorEvidence?.length && (
                <button onClick={() => setModal('sourceHistory')}>Imported evidence</button>
              )}
            </section>
          )}
          {walletOverview && walletWindow && (
            <section className="wallet-scope" aria-label="Wallet activity">
              <div aria-live="polite">
                <strong>
                  {events.length - walletFeeCount}{' '}
                  {events.length - walletFeeCount === 1 ? 'transfer' : 'transfers'} shown
                  {walletFeeCount > 0 &&
                    ' · ' +
                      walletFeeCount +
                      (walletFeeCount === 1 ? ' network fee' : ' network fees')}
                </strong>
                <span>
                  {walletWindow.fromTime !== undefined && walletWindow.toTime !== undefined
                    ? new Date(walletWindow.fromTime * 1000).toISOString().slice(0, 10) +
                      ' – ' +
                      new Date(walletWindow.toTime * 1000).toISOString().slice(0, 10) +
                      ' UTC · '
                    : s.authorEvidence?.length
                      ? 'Imported · '
                      : 'Latest '}
                  {walletWindow.transactions} wallet transactions checked
                </span>
                {!readonly && (
                  <button
                    onClick={() => {
                      const date = incidentAddress(s.view.walletAddress!)?.date ?? '';
                      setPeriodStart(date);
                      setPeriodEnd(date);
                      setModal('period');
                    }}
                  >
                    {incidentAddress(s.view.walletAddress!)
                      ? 'Open incident period'
                      : 'Open date range'}
                  </button>
                )}
                <button className="scope-filter" onClick={() => setModal('filters')}>
                  {s.view.minimumUsd ? 'From $' + s.view.minimumUsd : 'All amounts'}
                  {s.view.minimumUsd && s.view.showUnpriced ? ' + unpriced' : ''}
                </button>
              </div>
              <div>
                {unknownPrices > 0 && (
                  <button
                    aria-pressed={!!s.view.showUnpriced}
                    onClick={() => {
                      setView({ showUnpriced: !s.view.showUnpriced });
                      setStep(0);
                      setProgress(1);
                      setPlaying(false);
                    }}
                  >
                    {s.view.showUnpriced ? 'Hide' : 'Show'} {unknownPrices} unpriced
                  </button>
                )}
                {!readonly &&
                  (walletWindow.cursor ? (
                    <>
                      <select
                        aria-label="Older transactions per batch"
                        value={walletPageSize}
                        onChange={(e) => setWalletPageSize(Number(e.target.value))}
                      >
                        <option value={20}>20 transactions</option>
                        <option value={100}>100 transactions</option>
                      </select>
                      <button
                        className="secondary"
                        disabled={busy || !!activeJob}
                        onClick={() => void run(() => loadWalletPage(walletPageSize))}
                      >
                        {busy ? 'Loading…' : 'Load older'}
                      </button>
                    </>
                  ) : (
                    <span>
                      {s.authorEvidence?.length ? 'Imported history' : 'End of available history'}
                    </span>
                  ))}
                {s.view.walletAddress && !readonly && (
                  <button
                    className="outcome-trigger"
                    onClick={() =>
                      void run(async () => {
                        const data = await api('/traces/' + s.id + '/wallet-history');
                        setWallet(data);
                        setPicked([]);
                        setModal('wallet');
                      })
                    }
                  >
                    Wallet history ↗
                  </button>
                )}
              </div>
            </section>
          )}
          {showSales ? (
            <SaleGraph
              s={s}
              items={alerts}
              back={() => {
                setSaleView({ id: s.id, open: false });
                setPoolView({ id: s.id, open: false });
              }}
              inspect={(e) => {
                setSaleView({ id: s.id, open: false });
                setPoolView({ id: s.id, open: false });
                revealTransfer(e);
              }}
            />
          ) : showPool ? (
            <PoolGraph
              key={s.id}
              items={poolItems}
              back={() => setPoolView({ id: s.id, open: false })}
              inspect={(id) => {
                setPoolView({ id: s.id, open: false });
                const movement = allGraphEvents(s).find((e) => e.id === id);
                if (movement) revealTransfer(movement);
                else setSelection(id);
              }}
            />
          ) : (
            <>
              <div id="board-controls" />
              <SourceBalance s={s} compact />
              <div className="work-area">
                <div className="canvas-area">
                  <Graph
                    key={s.id}
                    compactTools={compact ? mapTools : undefined}
                    compactDetail={compact ? mapDetail : undefined}
                    compactDock={compact ? mapDock : undefined}
                    snapshot={s}
                    reverseFit={reverseFit}
                    revealMovement={revealMovement}
                    onPreviewMovement={setPreviewMovement}
                    step={step}
                    progress={motion ? progress : 1}
                    onSelect={select}
                    onNavigate={(index) => {
                      setPlaying(false);
                      setStep(index);
                      setProgress(1);
                      setSelection('');
                    }}
                    onExpand={expand}
                    onHideTransaction={hideTransaction}
                    onHideAccount={readonly ? undefined : hideAccount}
                    inspected={modal ? undefined : selection}
                    onPosition={(id, x, y) =>
                      boardChange({ positions: { ...s.view.positions, [id]: { x, y } } })
                    }
                    editing={editing}
                    change={boardChange}
                    undo={() => undoBoard()}
                    noteTools={noteTools}
                    openNotes={() => setModal('notes')}
                    findLinks={findLinks}
                    readonly={readonly}
                    follow={follow && motion}
                    onManual={manual}
                  />
                  <CompactSlot host={compact ? mapTools : undefined}>
                    <div className="graph-toolbar">
                      <IconButton
                        label="Graph filters"
                        active={modal === 'filters'}
                        onClick={() => setModal('filters')}
                      >
                        <Settings2 size={18} />
                      </IconButton>
                      <IconButton label="Analyze flows" onClick={() => setModal('flows')}>
                        <GitBranch size={18} />
                      </IconButton>
                      {!!s.view.focusEvents?.length && (
                        <button className="secondary" onClick={() => setView({ focusEvents: [] })}>
                          {!s.view.walletAddress &&
                          !s.rootEventId &&
                          s.transactions.some((t) => t.actions.some((a) => a.poolSwap))
                            ? 'Show all transfers'
                            : 'Clear focus'}
                        </button>
                      )}
                      {!!s.view.pinnedEvents?.length && (
                        <button
                          className="secondary"
                          title="Apply map filters again to manually added transfers. Their evidence stays loaded."
                          onClick={() => {
                            const patch = { pinnedEvents: [] };
                            if (readonly) setView(patch);
                            else boardChange(patch);
                            setPlaying(false);
                            setStep(initialEvidenceStep({ ...s, view: { ...s.view, ...patch } }));
                            setSelection('');
                          }}
                        >
                          Unpin added ({s.view.pinnedEvents.length})
                        </button>
                      )}
                      {!!s.view.marketEvents?.length && !readonly && (
                        <button
                          className="secondary"
                          onClick={() => boardChange({ marketEvents: [] })}
                        >
                          Hide added routes
                        </button>
                      )}
                      <IconButton label="Search graph" onClick={() => setModal('find')}>
                        <Search size={18} />
                      </IconButton>
                      <IconButton
                        label="Follow camera"
                        active={follow}
                        onClick={() => setFollow(!follow)}
                      >
                        <LocateFixed size={18} />
                      </IconButton>

                      {!readonly && (
                        <IconButton
                          label="Add map note"
                          disabled={activeJob?.kind === 'trace'}
                          onClick={addMapNote}
                        >
                          <SquarePen size={18} />
                        </IconButton>
                      )}
                      <IconButton label="Notes and labels" onClick={() => setModal('notes')}>
                        <MessageSquare size={18} />
                      </IconButton>
                      <IconButton label="Graph legend" onClick={() => setModal('legend')}>
                        <CircleHelp size={18} />
                      </IconButton>
                      {!readonly && (
                        <details
                          className="more-tools"
                          open={compact || undefined}
                          onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                              e.currentTarget.open = false;
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.currentTarget.open = false;
                              e.currentTarget.querySelector('summary')?.focus();
                            }
                          }}
                        >
                          <summary aria-label="Investigation tools" title="Investigation tools">
                            •••
                          </summary>
                          <div
                            className="tools-list"
                            onClick={(e) => {
                              const menu = e.currentTarget.closest('details');
                              if (menu) menu.open = false;
                            }}
                          >
                            <IconButton
                              label="Choose origin transfer"
                              disabled={activeJob?.kind === 'trace'}
                              onClick={() => setModal('origin')}
                            >
                              <Waypoints size={17} />
                              <span>Choose origin</span>
                            </IconButton>
                            <IconButton label="Export investigation" onClick={openExport}>
                              <Download size={17} />
                              <span>Export</span>
                            </IconButton>
                            <IconButton
                              label="Revision history"
                              onClick={() =>
                                run(async () => {
                                  setRevisions(await api('/traces/' + s.id + '/revisions'));
                                  setModal('revisions');
                                })
                              }
                            >
                              <RotateCcw size={17} />
                              <span>Revision history</span>
                            </IconButton>
                          </div>
                        </details>
                      )}
                    </div>
                    <div className="graph-summary">
                      {alerts.length > 0 && (
                        <button
                          className="outcome-trigger"
                          onClick={() => {
                            setPlaying(false);
                            setSaleView({ id: s.id, open: true });
                          }}
                        >
                          Token sale alerts ({alerts.length}) ↗
                        </button>
                      )}
                      {sales.length > 0 && !readonly && (
                        <button
                          className="outcome-trigger"
                          onClick={() => setModal('saleEvidence')}
                        >
                          Check token sale ↗
                        </button>
                      )}
                      {poolItems.length > 0 && (
                        <button
                          className="outcome-trigger"
                          onClick={() => {
                            setPlaying(false);
                            setPoolView({ id: s.id, open: true });
                          }}
                        >
                          Pool activity ({poolItems.length}) ↗
                        </button>
                      )}
                      {s.rootEventId && (
                        <button className="outcome-trigger" onClick={() => setModal('outcome')}>
                          Fund outcome <ArrowUpRight size={12} />
                        </button>
                      )}
                      {!walletOverview && !standaloneActivity(s) && (
                        <>
                          {s.transactions.length === 1 && s.transactions[0].nonce?.length ? (
                            <button
                              className="outcome-trigger"
                              onClick={() => setSelection(s.transactions[0].signature)}
                            >
                              {nonceTitle(s.transactions[0].nonce[0])} <ArrowUpRight size={12} />
                            </button>
                          ) : null}
                          <span>{events.length} replay steps</span>
                          <span>
                            {s.transactions.length}{' '}
                            {s.transactions.length === 1 ? 'transaction' : 'transactions'}
                          </span>
                          <span
                            className={
                              s.coverage.some((c) => c.status === 'partial') ? 'warning-text' : ''
                            }
                          >
                            {s.coverage.length
                              ? `${s.coverage.filter((c) => c.status === 'complete').length}/${s.coverage.length} history windows complete`
                              : 'History not expanded'}
                          </span>
                        </>
                      )}
                    </div>
                    {!s.view.walletAddress &&
                      !s.rootEventId &&
                      !readonly &&
                      !standaloneActivity(s) && (
                        <button className="origin-prompt" onClick={() => setModal('origin')}>
                          <Waypoints size={17} />
                          Choose an origin transfer to start tracing
                          <ArrowRight size={15} />
                        </button>
                      )}
                  </CompactSlot>
                  {activeJob && (
                    <div className="job-card">
                      <LoaderCircle size={16} className="spin" />
                      <div>
                        <b>{activeJob.progress?.phase ?? 'Queued'}</b>
                        {activeJob.state === 'queued' && (
                          <span>
                            Waiting for worker ·{' '}
                            {Math.max(
                              0,
                              Math.floor((Date.now() - Date.parse(activeJob.created_at)) / 1000),
                            )}{' '}
                            s
                          </span>
                        )}
                        {activeJob.state === 'queued' &&
                          Date.now() - Date.parse(activeJob.created_at) > 30000 && (
                            <span>
                              Worker has not picked up this task. Saved evidence is available under
                              Share.
                            </span>
                          )}
                        {activeJob.updated_at && (
                          <span>
                            Last update {new Date(activeJob.updated_at).toISOString().slice(11, 19)}{' '}
                            UTC
                          </span>
                        )}
                        <span>
                          {activeJob.kind === 'export'
                            ? `${activeJob.progress?.progress ?? 0}%`
                            : `${activeJob.progress?.transactions ?? 0} transactions · ${activeJob.progress?.requests ?? 0} requests`}
                        </span>
                      </div>
                      <IconButton
                        label="Cancel task"
                        onClick={() =>
                          void run(async () => {
                            await post('/jobs/' + activeJob.id + '/cancel');
                            setMessage(
                              'Cancellation requested. Waiting for the current operation to stop.',
                            );
                          })
                        }
                      >
                        <Square size={14} />
                      </IconButton>
                    </div>
                  )}
                  {!activeJob &&
                    !syncingTrace &&
                    latestJob?.state === 'completed' &&
                    latestJob.id !== dismissedJob && (
                      <CompactSlot host={compact ? mapTools : undefined}>
                        <div className="job-card completed" role="status">
                          <Check size={16} />
                          <div>
                            <b>{latestJob.kind === 'export' ? 'Export ready' : 'Trace complete'}</b>
                            <span>
                              {latestJob.kind === 'export'
                                ? 'Download your saved replay.'
                                : latestJob.progress?.proceeds
                                  ? `${latestJob.progress.proceeds.protocol} swap output followed to ${short(latestJob.progress.proceeds.owner)}.`
                                  : `${latestJob.progress?.transactions ?? s.transactions.length} transactions / ${latestJob.progress?.addresses ?? 0} accounts checked.`}
                            </span>
                          </div>
                          {latestJob.artifact ? (
                            <a className="secondary" href={'/api/artifacts/' + latestJob.artifact}>
                              Download export
                            </a>
                          ) : (
                            <button
                              className="secondary"
                              onClick={() => {
                                setDismissedJob(latestJob.id);
                                setStep(0);
                                setProgress(0);
                                setMotion(true);
                                setReplayOpen(true);
                                setPlaying(true);
                              }}
                            >
                              Replay trace
                            </button>
                          )}
                          <IconButton
                            label="Dismiss task status"
                            onClick={() => setDismissedJob(latestJob.id)}
                          >
                            <X size={14} />
                          </IconButton>
                        </div>
                      </CompactSlot>
                    )}
                  {!activeJob &&
                    jobs[0] &&
                    ['partial', 'cancelled', 'failed'].includes(jobs[0].state) && (
                      <div className="job-card notice">
                        <div>
                          <b>{jobs[0].state}</b>
                          <span>{jobs[0].error ?? jobs[0].progress?.phase}</span>
                        </div>
                        <button
                          className="secondary"
                          onClick={() =>
                            void run(async () => {
                              await post('/jobs/' + jobs[0].id + '/resume');
                              setJobs(await api('/traces/' + s.id + '/jobs'));
                            })
                          }
                        >
                          Resume
                        </button>
                      </div>
                    )}
                  {!replayOpen && events.length > 0 && (
                    <CompactSlot host={compact ? mapDock : undefined}>
                      <button
                        className="replay-launch"
                        aria-label="Play replay"
                        onClick={toggleReplay}
                      >
                        <Play size={15} /> Replay
                      </button>
                    </CompactSlot>
                  )}
                  {replayOpen && (
                    <div className="player" role="group" aria-label="Replay controls">
                      <IconButton
                        label={playing ? 'Pause replay' : 'Play replay'}
                        onClick={toggleReplay}
                        disabled={!events.length}
                      >
                        {playing ? <Pause size={19} /> : <Play size={19} />}
                        <span>{playing ? 'Pause' : 'Replay'}</span>
                      </IconButton>
                      <IconButton
                        label="Previous step"
                        disabled={!step}
                        onClick={() => {
                          setPlaying(false);
                          setStep(Math.max(0, step - 1));
                          setProgress(1);
                        }}
                      >
                        <ChevronLeft size={18} />
                      </IconButton>
                      <IconButton
                        label="Next step"
                        disabled={step >= events.length - 1}
                        onClick={() => {
                          setPlaying(false);
                          setStep(Math.min(events.length - 1, step + 1));
                          setProgress(1);
                        }}
                      >
                        <ChevronRight size={18} />
                      </IconButton>
                      <div className="scrubber">
                        <input
                          aria-label="Replay step"
                          type="range"
                          min={0}
                          max={Math.max(0, events.length - 1)}
                          value={step}
                          onChange={(e) => {
                            setPlaying(false);
                            setStep(Number(e.target.value));
                            setProgress(1);
                          }}
                        />
                        <div>
                          <span>
                            STEP {events.length ? step + 1 : 0} / {events.length}
                          </span>
                          <span>
                            {current?.time
                              ? new Date(current.time * 1000)
                                  .toISOString()
                                  .slice(0, 19)
                                  .replace('T', ' ') + ' UTC'
                              : 'Time unavailable'}
                          </span>
                        </div>
                      </div>
                      <select
                        aria-label="Replay speed"
                        value={speed}
                        onChange={(e) => setSpeed(Number(e.target.value))}
                      >
                        {[0.5, 1, 2, 4].map((v) => (
                          <option value={v} key={v}>
                            {v}×
                          </option>
                        ))}
                      </select>
                      <IconButton
                        label="Close replay"
                        onClick={() => {
                          setPlaying(false);
                          setReplayOpen(false);
                        }}
                      >
                        <X size={16} />
                      </IconButton>
                    </div>
                  )}
                </div>
                {compact && (
                  <div className="mobile-map-dock" ref={setMapDock}>
                    {!readonly && (
                      <button
                        className="mobile-connect"
                        disabled={saving}
                        onClick={() => findLinks()}
                      >
                        <Waypoints size={17} /> Find connection
                      </button>
                    )}
                  </div>
                )}
                {compact && <div className="mobile-map-detail" ref={setMapDetail} />}
                {caption &&
                  !selection &&
                  (!walletOverview || replayOpen) &&
                  !(compact && previewMovement) && (
                    <aside className="transfer-caption" aria-label="Current movement">
                      <button
                        className="caption-inspect"
                        onClick={() => setSelection(caption.id)}
                        title="Inspect this transfer"
                      >
                        <span>
                          {short(caption.sourceOwner ?? caption.source)} →{' '}
                          {short(caption.targetOwner ?? caption.target)}
                        </span>
                        <strong>
                          <small>
                            {caption.kind === 'transfer' ? 'Total transferred' : caption.kind}
                          </small>{' '}
                          <TokenIcon event={caption} time={caption.time} asset={caption.asset} />
                          {formatAmount(
                            caption.amount,
                            caption.asset.decimals,
                            caption.asset.decimals,
                          )}{' '}
                          {caption.asset.symbol}
                        </strong>
                        {compact && selectedPath && (
                          <CurrentPathLine s={s} event={caption} path={selectedPath} />
                        )}
                      </button>
                      <TransferResult s={s} event={caption} {...historyControls} />
                    </aside>
                  )}
                {selection && (
                  <Inspector
                    s={s}
                    shareToken={shareToken}
                    onMapRoute={(tx, ids, event) => {
                      const marketEvents = [...new Set([...(s.view.marketEvents ?? []), ...ids])];
                      const transactions = s.transactions.map((t) =>
                        t.signature === tx.signature ? tx : t,
                      );
                      const selectedIds = new Set([...ids, event.id]);
                      const patch = {
                        marketEvents,
                        ...revealPatch(
                          s.view,
                          transactions.flatMap((t) =>
                            t.events.filter((e) => selectedIds.has(e.id)),
                          ),
                        ),
                      };
                      boardChange(patch);
                      setS((current) =>
                        current?.id === s.id ? { ...current, transactions } : current,
                      );
                      const index = eventList({
                        ...s,
                        transactions,
                        view: { ...s.view, ...patch },
                      }).findIndex((e) => e.id === event.id);
                      setPlaying(false);
                      if (index >= 0) {
                        setStep(index);
                        setProgress(1);
                        setRevealMovement({ id: event.id });
                      }
                    }}
                    onReveal={revealTransfer}
                    onLoadPayments={
                      readonly
                        ? undefined
                        : (output) =>
                            void run(async () => {
                              setPlaying(false);
                              const saved = dirty ? await save() : s;
                              const next = await post<Snapshot>(
                                '/traces/' + s.id + '/market-outflows',
                                { revision: saved.revision, outputId: output.id },
                              );
                              if (draft.current.s?.id !== s.id) return;
                              const local = draft.current;
                              if (!local.s || local.s.revision !== saved.revision) return;
                              const merged = local.dirty
                                ? { ...next, title: local.s.title, view: local.s.view }
                                : next;
                              setS(merged);
                              const visible = eventList(merged);
                              const index = visible.findIndex((e) => e.id === output.id);
                              setStep(index >= 0 ? index : Math.max(0, visible.length - 1));
                              if (index >= 0) setRevealMovement({ id: output.id });
                              setProgress(1);
                            })
                    }
                    selection={selection}
                    step={step}
                    onSelect={select}
                    onSeek={(i) => {
                      setStep(i);
                      if (events[i]) setRevealMovement({ id: events[i].id });
                      setProgress(1);
                      setPlaying(false);
                    }}
                    historyControls={historyControls}
                    onRoot={chooseRoot}
                    onClose={() => setSelection('')}
                    onHide={hideAccount}
                    stopReason={
                      jobs.find((j) => j.kind === 'trace' && j.progress?.boundaries?.[selection])
                        ?.progress.boundaries[selection]
                    }
                    onCurate={(signature, only) => {
                      if (!only) return hideTransaction(signature);
                      const hidden = s.transactions
                        .filter((t) => t.signature !== signature)
                        .map((t) => t.signature);
                      boardChange({ hiddenTransactions: hidden });
                      setSelection('');
                    }}
                    onFunding={(address) => updateSourceEvidence(address)}
                    sourceSearch={sourceSearch}
                    reverse={
                      readonly
                        ? undefined
                        : {
                            running: reverseBusy,
                            disabled: !!historyControls.disabled || saving,
                            start: traceBack,
                            check: () => checkSources(),
                            checking,
                            pause: () => {
                              pauseReverse.current = true;
                              setMessage('Pausing after the current page…');
                            },
                          }
                    }
                    onAddSource={(anchor, credit) => updateSourceEvidence({ anchor, credit })}
                    readonly={readonly}
                  />
                )}
              </div>
            </>
          )}
        </>
      )}
      <input
        ref={upload}
        hidden
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file)
            void run(async () => {
              const data = JSON.parse(await file.text());
              const next = await post<Snapshot>('/import', {
                title: file.name.replace(/\.json$/, ''),
                ...(data.format === 'stria-evidence'
                  ? {
                      transactions: data.transactions,
                      parsed: data.parsed,
                      snapshot: data.snapshot,
                    }
                  : { transactions: Array.isArray(data) ? data : [data] }),
              });
              setS(next);
              history.replaceState({}, '', `/?trace=${next.id}`);
              const activity = standaloneActivity(next);
              setSelection(activity?.signature ?? '');
              setDirty(false);
              setPlaying(false);
              setStep(initialEvidenceStep(next));
              setProgress(1);
              setModal(next.rootEventId || next.view.walletAddress || activity ? '' : 'origin');
            });
          e.target.value = '';
        }}
      />
      {modal && (
        <Modal
          title={
            (
              {
                mapTools: 'Investigation tools',
                highlights: 'Map highlights',
                connections: 'Find connection',
                period: 'Open wallet activity by date',
                contributions: 'Source contributions',
                curate: 'Hidden on this map',
                sourceHistory: 'Attribution sources and evidence',
                wallet: 'Wallet transactions',
                origin: 'Choose an origin',
                root: 'Start tracing',
                trace: 'Follow outflows',
                filters: 'Graph settings',
                legend: 'Graph legend',
                flows: 'Analyze flows',
                saleEvidence: 'Check token sale',
                recent: 'Your investigations',
                share: 'Share this revision',
                export: 'Export investigation',
                notes: 'Notes & labels',
                find: 'Find an account',
                outcome: 'Fund outcome',
                status: 'Workspace status',
                revisions: 'Revision history',
              } as any
            )[modal] ?? modal
          }
          close={() => setModal('')}
        >
          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}
          {message && (
            <div className="inline-status" role="status">
              {message}
            </div>
          )}
          {busy && (
            <p role="status" className="muted">
              Loading…
            </p>
          )}
          {modal === 'mapTools' && (
            <div
              className="compact-menu"
              onClickCapture={(e) => {
                if ((e.target as Element).closest('button,a')) setModal('');
              }}
            >
              <section>
                <h3>Investigation</h3>
                <div ref={setCaseTools} />
              </section>
              <section>
                <h3>Map</h3>
                <div ref={setMapTools} />
              </section>
            </div>
          )}
          {modal === 'highlights' && s && (
            <MapDiscover
              snapshot={s}
              events={events}
              initialCategory={highlightCategory}
              onToggleContext={
                s.view.focusEvents?.length || s.view.connectionPath?.length
                  ? () => setView({ showFocusContext: !s.view.showFocusContext })
                  : s.rootEventId
                    ? () => setView({ showContext: !s.view.showContext })
                    : undefined
              }
              onChoose={(id) => {
                const index = events.findIndex((event) => event.id === id);
                if (index < 0) return;
                if (showSales) setSaleView({ id: s.id, open: false });
                if (showPool) setPoolView({ id: s.id, open: false });
                setPlaying(false);
                setStep(index);
                setProgress(1);
                setSelection(id);
                setRevealMovement({ id });
                setModal('');
              }}
            />
          )}
          {modal === 'connections' && (
            <Connections
              s={s}
              initial={linkSeeds}
              historyBlocked={dirty || saving || syncingTrace || activeJob?.kind === 'trace'}
              loaded={(next) => {
                setS(next);
                setStep(Math.max(0, eventList(next).length - 1));
                history.replaceState({}, '', '/?trace=' + next.id);
              }}
              apply={(ids, fresh) => {
                if (s) {
                  const hadFullContext =
                    !s.view.focusEvents?.length &&
                    !s.view.connectionPath?.length &&
                    !!s.rootEventId &&
                    !!s.view.showContext;
                  const keep = fresh
                    ? []
                    : s.view.focusEvents?.length
                      ? s.view.focusEvents
                      : s.view.connectionPath?.length
                        ? s.view.connectionPath
                        : hadFullContext
                          ? [s.rootEventId!]
                          : eventList(s).map((e) => e.id);
                  const selectedIds = new Set(ids);
                  const view = {
                    focusEvents: [...new Set([...keep, ...ids])],
                    connectionPath: ids,
                    showFocusContext: !fresh && (!!s.view.showFocusContext || hadFullContext),
                    ...revealPatch(
                      s.view,
                      s.transactions.flatMap((t) => t.events.filter((e) => selectedIds.has(e.id))),
                    ),
                  };
                  boardChange(view);
                  setStep(initialEvidenceStep({ ...s, view: { ...s.view, ...view } }));
                  setProgress(1);
                  setSelection('');
                }
                setModal('');
              }}
            />
          )}
          {modal === 'saleEvidence' && s && (
            <div className="settings">
              <p>
                Open a new investigation with creation evidence and nearby seller activity. Checks
                up to 24 transactions before the sale and 64 from the sale onward. Also checks up to
                six upstream token accounts, 48 transactions each, across three hops. Results cover
                loaded history.
              </p>
              {sales.map((row) => (
                <button
                  disabled={busy}
                  key={row.action.id}
                  className="secondary"
                  onClick={() =>
                    void run(async () => {
                      if (dirty) await save();
                      const next = await post<Snapshot>('/traces/' + s.id + '/sale-evidence', {
                        actionId: row.action.id,
                      });
                      setS(next);
                      setDirty(false);
                      setPlaying(false);
                      setStep(0);
                      setSelection('');
                      setModal('');
                      history.replaceState(
                        {},
                        '',
                        '/?trace=' + next.id + '&sale=' + encodeURIComponent(row.action.id),
                      );
                      if (!saleAlerts(next).some((a) => a.action.id === row.action.id))
                        setMessage(
                          'No creator or issuance alert for the requested sale within the loaded history.',
                        );
                    })
                  }
                >
                  {row.sold.asset.symbol} → {row.received.asset.symbol} · {row.action.protocol} ·
                  slot {row.tx.slot} · ix {row.action.path}
                </button>
              ))}
            </div>
          )}
          {modal === 'flows' && s && (
            <FlowAnalysis
              expand={expand}
              key={s.id}
              s={s}
              busy={busy}
              readonly={readonly}
              lookup={(address) => updateSourceEvidence(address)}
              configure={(comparisonInputs) => setView({ comparisonInputs })}
              focus={(rows) => {
                setView({ focusEvents: [...new Set(rows.map((e) => e.id))] });
                setStep(Math.max(0, new Set(rows.map((e) => e.id)).size - 1));
                setProgress(1);
                setSelection('');
                setModal('');
              }}
              load={(query) =>
                void run(async () => {
                  const saved = await save();
                  setS(
                    await post('/traces/' + saved.id + '/comparison-input', {
                      query,
                      revision: saved.revision,
                    }),
                  );
                })
              }
            />
          )}
          {modal === 'outcome' && s && (
            <Outcome
              s={s}
              inspect={(e) => {
                revealTransfer(e);
                setModal('');
              }}
            />
          )}
          {modal === 'period' && s?.view.walletAddress && (
            <>
              <p>
                Open a separate investigation for this wallet. Dates include the whole day in UTC.
              </p>
              <label>
                From (UTC)
                <input
                  type="date"
                  value={periodStart}
                  onChange={(e) => setPeriodStart(e.target.value)}
                />
              </label>
              <label>
                Through (UTC)
                <input
                  type="date"
                  min={periodStart}
                  value={periodEnd}
                  onChange={(e) => setPeriodEnd(e.target.value)}
                />
              </label>
              <button
                className="primary full"
                disabled={busy || !periodStart || !periodEnd || periodEnd < periodStart}
                onClick={() =>
                  void run(async () => {
                    if (dirty) await save();
                    await openWallet(s.view.walletAddress!, {
                      start: periodStart,
                      end: periodEnd,
                    });
                  })
                }
              >
                Open period
              </button>
            </>
          )}
          {modal === 'contributions' && s && (
            <SourceMap
              more={readonly ? undefined : () => checkSources(true)}
              checking={checking || !!busy || saving}
              s={s}
              open={(e) => {
                setModal('');
                revealTransfer(e);
              }}
            />
          )}
          {modal === 'curate' && s && (
            <HiddenItems snapshot={s} restore={readonly ? undefined : restoreHidden} />
          )}
          {modal === 'sourceHistory' && s && (
            <>
              {(s.originHistory?.length
                ? s.originHistory
                : originEvent
                  ? [{ eventId: originEvent.id, amount: s.rootAmount, revision: s.revision }]
                  : []
              ).map((entry, i) => {
                const event = s.transactions
                  .flatMap((t) => t.events)
                  .find((e) => e.id === entry.eventId);
                return (
                  event && (
                    <p key={i}>
                      Revision {entry.revision} ·{' '}
                      {formatAmount(entry.amount, event.asset.decimals, event.asset.decimals)}{' '}
                      {event.asset.symbol} ·{' '}
                      <a
                        href={'https://solscan.io/tx/' + event.signature}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(event.sourceOwner ?? event.source)} →{' '}
                        {short(event.targetOwner ?? event.target)}
                      </a>
                    </p>
                  )
                );
              })}
              {s.authorEvidence?.map((a, i) => (
                <section key={i}>
                  <h3>Author’s record · revision {a.revision}</h3>
                  <p>
                    {a.calculation} · {a.coverage.length} recorded intervals
                  </p>
                  {a.coverage.map((c, j) => (
                    <p key={j}>
                      {short(c.address)} · slots {c.fromSlot}–{c.toSlot} · {c.status} (author)
                    </p>
                  ))}
                </section>
              ))}
              {!!s.authorEvidence?.length && (
                <p>
                  Independent checks in this workspace:{' '}
                  {s.coverage.filter((c) => c.status === 'complete').length}. Historical valuations
                  come from the imported file.
                </p>
              )}
            </>
          )}
          {modal === 'wallet' && wallet && (
            <>
              <p className="muted">
                <RiskLabels address={wallet.address} index={wallet.addressWarnings} />
                {wallet.accountNames?.[wallet.address] ?? short(wallet.address, 10)} · Choose a
                transaction to inspect on this map. All loaded transactions, including amounts below
                the graph minimum. Newest first · UTC.
              </p>
              {!readonly && s && (
                <div className="curation-actions">
                  <span>{picked.length} selected</span>
                  <button
                    disabled={busy || !picked.length}
                    onClick={() => {
                      boardChange({
                        hiddenTransactions: [
                          ...new Set([...(s.view.hiddenTransactions ?? []), ...picked]),
                        ],
                      });
                      setModal('');
                      setSelection('');
                    }}
                  >
                    Hide selected
                  </button>
                  <button
                    disabled={busy || !picked.length}
                    onClick={() => {
                      boardChange({
                        hiddenTransactions: s.transactions
                          .filter((tx) => !picked.includes(tx.signature))
                          .map((tx) => tx.signature),
                      });
                      setModal('');
                      setSelection('');
                    }}
                  >
                    Keep only selected in loaded history
                  </button>
                </div>
              )}
              {!wallet.transactions.length && (
                <p role="status">
                  This address is valid. No transactions were returned on Solana Mainnet. Check the
                  network or paste a transaction signature.
                </p>
              )}
              <div className="origin-list">
                {wallet.transactions.map((tx) => {
                  const [first, ...rest] = tx.movements;
                  const movement = (m: typeof first) => {
                    const who = (a: string) => (
                      <>
                        {a === wallet.address
                          ? 'This wallet'
                          : (wallet.accountNames?.[a] ?? short(a))}
                        {addressWarnings(a, wallet.addressWarnings).map((w) => (
                          <small key={w.source} className={'address-warning risk-' + w.status}>
                            {' '}
                            ⚠ {warningStatus[w.status]} · {w.title} · {w.publisher}
                          </small>
                        ))}
                      </>
                    );
                    return (
                      <span className="wallet-movement">
                        <b>
                          <TokenIcon fill={m.fill} time={tx.time} asset={m} />
                          {formatAmount(m.amount, m.decimals, m.decimals)} {m.symbol}
                        </b>
                        <span title={m.source + ' → ' + m.target}>
                          {who(m.source)} → {who(m.target)}
                        </span>
                      </span>
                    );
                  };
                  return (
                    <div key={tx.signature} className="wallet-history-row">
                      {!readonly && (
                        <input
                          disabled={busy}
                          className="pick-transaction"
                          type="checkbox"
                          checked={picked.includes(tx.signature)}
                          aria-label={'Select ' + tx.signature}
                          onChange={(e) =>
                            setPicked(
                              e.target.checked
                                ? [...picked, tx.signature]
                                : picked.filter((v) => v !== tx.signature),
                            )
                          }
                        />
                      )}
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (!s) return;
                          const idx = events.findIndex(
                            (e) => e.signature === tx.signature && e.kind === 'transfer',
                          );
                          setPlaying(false);
                          setProgress(1);
                          if (idx >= 0) setStep(idx);
                          setSelection(idx >= 0 ? events[idx].id : tx.signature);
                          setModal('');
                        }}
                      >
                        <div>
                          {first ? (
                            movement(first)
                          ) : (
                            <b>
                              {tx.failed
                                ? 'Failed transaction'
                                : tx.nonce
                                  ? nonceTitle(tx.nonce)
                                  : 'No decoded transfers'}
                            </b>
                          )}
                          <small>
                            {tx.time
                              ? new Date(tx.time * 1000)
                                  .toISOString()
                                  .replace('T', ' ')
                                  .slice(0, 19) + ' UTC'
                              : 'Slot ' + tx.slot}{' '}
                            ·{' '}
                            {[
                              ...(tx.nonce && (first || tx.failed) ? [nonceTitle(tx.nonce)] : []),
                              ...(tx.poolActivity ?? []),
                              ...tx.protocols,
                            ].join(' · ') || short(tx.signature, 8)}
                          </small>
                        </div>
                        <ChevronRight size={16} />
                      </button>
                      {rest.length > 0 && (
                        <details>
                          <summary>
                            {rest.length} more {rest.length === 1 ? 'transfer' : 'transfers'}
                          </summary>
                          {rest.map((m, i) => (
                            <div key={i}>{movement(m)}</div>
                          ))}
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
              {wallet.cursor && (
                <button
                  className="secondary full"
                  disabled={busy}
                  onClick={() => void run(() => loadWalletPage(walletPageSize))}
                >
                  Load older transactions
                </button>
              )}
              <p className="fine-print">
                {wallet.coverage}. This list is a starting point, not a complete wallet trace.
              </p>
            </>
          )}
          {modal === 'origin' && (
            <>
              <p className="muted">
                1. Choose the transfer to track. 2. Set its amount. 3. Replay it, or use Auto-trace
                to load subsequent outflows.
              </p>
              {s && !allGraphEvents(s).some((e) => e.kind === 'transfer') && (
                <p>
                  No transferable movements were decoded in this transaction. Inspect Sources & raw
                  for its status and instructions, or choose another transaction.
                </p>
              )}
              <div className="origin-list">
                {(s ? allGraphEvents(s) : [])
                  .filter((e) => e.kind === 'transfer')
                  .map((e) => (
                    <button key={e.id} onClick={() => chooseRoot(e)}>
                      <div>
                        <b>
                          {formatAmount(e.amount, e.asset.decimals, 5)} {e.asset.symbol}
                        </b>
                        <span>
                          {short(e.sourceOwner ?? e.source)} → {short(e.targetOwner ?? e.target)}
                        </span>
                      </div>
                      <ChevronRight size={16} />
                    </button>
                  ))}
              </div>
            </>
          )}
          {modal === 'root' && root && s && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const next = await save({
                    view: continuationView(s),
                    rootEventId: root.id,
                    rootAmount: parseAmount(rootAmount, root.asset.decimals),
                  });
                  setStep(
                    Math.max(
                      0,
                      eventList(next).findIndex((e) => e.id === root.id),
                    ),
                  );
                  setProgress(0);
                  setSelection('');
                  setModal('');
                  setPlaying(false);
                  setReplayOpen(false);
                  setMessage(
                    'Origin selected. Replay animates loaded transfers; Auto-trace loads subsequent outflows.',
                  );
                });
              }}
            >
              <p className="muted">
                {short(root.sourceOwner ?? root.source)} → {short(root.targetOwner ?? root.target)}
              </p>
              <label htmlFor="root-amount">Amount to attribute ({root.asset.symbol})</label>
              <input
                id="root-amount"
                inputMode="decimal"
                value={rootAmount}
                onChange={(e) => setRootAmount(e.target.value)}
              />
              <p className="fine-print">
                Other holdings are outside this selected trace. {s.model} is a calculation rule, not
                proof of identity.
              </p>
              <button className="primary full" disabled={busy}>
                Set origin <ArrowRight size={15} />
              </button>
            </form>
          )}
          {modal === 'trace' && s && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  let trace = s;
                  if (useBranchOrigin) {
                    if (!followOrigin) throw new Error('Choose an incoming transfer to follow.');
                    trace = await save({
                      days: windowDays,
                      view: continuationView(s),
                      rootEventId: followOrigin.id,
                      rootAmount: followOrigin.amount,
                    });
                    setDirty(false);
                    setSelection('');
                    setStep(
                      Math.max(
                        0,
                        eventList(trace).findIndex((e) => e.id === followOrigin.id),
                      ),
                    );
                    setProgress(1);
                    setSaleView({ id: trace.id, open: false });
                    setPoolView({ id: trace.id, open: false });
                  } else if (dirty || s.days !== windowDays || s.view.focusEvents?.length)
                    trace = await save({ days: windowDays, view: continuationView(s) });
                  await post('/traces/' + trace.id + '/expand', {
                    address: routed ? expandAddress : (proceedsAddress ?? expandAddress),
                    depth,
                    maxCalls: 150,
                    maxTransactions: 1500,
                    maxNodes: 200,
                  });
                  setJobs(await api('/traces/' + trace.id + '/jobs'));
                  setModal('');
                });
              }}
            >
              <label htmlFor="expand-address">Start from account</label>
              <input
                id="expand-address"
                value={expandAddress}
                onChange={(e) => setExpandAddress(e.target.value)}
                spellCheck={false}
              />
              {useBranchOrigin &&
                (followOrigin ? (
                  <>
                    <label htmlFor="follow-origin">Incoming transfer to follow</label>
                    <select
                      id="follow-origin"
                      value={followOrigin.id}
                      onChange={(e) => setFollowEventId(e.target.value)}
                    >
                      {followOrigins.map((event) => (
                        <option key={event.id} value={event.id}>
                          {formatAmount(event.amount, event.asset.decimals, event.asset.decimals)}{' '}
                          {event.asset.symbol} from {short(event.sourceOwner ?? event.source)} ·{' '}
                          {event.time
                            ? new Date(event.time * 1000).toLocaleString()
                            : 'Slot ' + event.slot}{' '}
                          · {event.path}
                        </option>
                      ))}
                    </select>
                    <p className="fine-print">
                      Adds subsequent transfers to this map. The selected transfer is the source for
                      attribution.
                    </p>
                  </>
                ) : (
                  <p className="notice">
                    No incoming transfer to follow here. Select an outgoing transfer as the origin,
                    then follow its recipient.
                    <button type="button" className="link" onClick={() => setModal('origin')}>
                      Choose transfer on this map
                    </button>
                  </p>
                ))}
              {proceedsAddress && (
                <p className="notice">
                  {routed?.protocol ?? seedSwap?.protocol} swap input. Follow the output at{' '}
                  {short(proceedsAddress)}.
                </p>
              )}
              <label htmlFor="depth">Maximum wallet hops</label>
              <select id="depth" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
                {Array.from({ length: maxTraceDepth }, (_, i) => i + 1).map((n) => (
                  <option value={n} key={n}>
                    {n} {n === 1 ? 'hop' : 'hops'}
                  </option>
                ))}
              </select>
              <label>
                Research window
                <select value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))}>
                  {[1, 7, 30, 90, 365].map((n) => (
                    <option value={n} key={n}>
                      {n} days from origin
                    </option>
                  ))}
                </select>
              </label>
              <p className="notice">
                Bounded to 150 API requests, 1,500 loaded transactions and 200 accounts. Stops at
                known services, incomplete evidence and configured limits.
              </p>
              <button
                className="primary full"
                disabled={busy || !!activeJob || (useBranchOrigin && !followOrigin)}
              >
                <GitBranch size={16} />
                {useBranchOrigin && s.rootEventId && s.rootEventId !== followOrigin?.id
                  ? 'Switch source and extend map'
                  : 'Extend map'}
              </button>
            </form>
          )}
          {modal === 'legend' && (
            <div className="graph-legend">
              <MapSignalKey />
              <h3>Transfers</h3>
              <dl>
                <dt className="legend-arrow">→</dt>
                <dd>
                  Funds move from sender to recipient. A return arrow points back to an earlier
                  account.
                </dd>
                <dt className="legend-step">→</dt>
                <dd>
                  Selected transfer or current Replay step. Its two accounts have orange rings.
                </dd>
                <dt className="legend-largest">→</dt>
                <dd>
                  Largest visible transfer and its estimated onward flow under the selected model.
                  Across assets, the comparison uses available historical USD prices.
                </dd>
                <dt>┄</dt>
                <dd>Dashed line: uncertain attribution.</dd>
                <dt>Σ</dt>
                <dd>
                  Total for one asset across transfers in the same direction. +N counts other assets
                  on that route.
                </dd>
              </dl>
              <h3>Account colours</h3>
              <dl>
                {[
                  ['dex', 'DEX, liquidity pool or DeFi'],
                  ['cex', 'Exchange wallet'],
                  ['bridge', 'Bridge'],
                  ['payment', 'Payments or staking'],
                  ['nft', 'NFT or governance'],
                  ['program', 'Other labelled accounts, programs, tokens and infrastructure'],
                ].map(([tone, name]) => (
                  <Fragment key={tone}>
                    <dt className="legend-dot" data-entity={tone} />
                    <dd>{name}</dd>
                  </Fragment>
                ))}
              </dl>
              <h3>On a node</h3>
              <dl>
                <dt>↗</dt>
                <dd>Follow outflows from this account.</dd>
                <dt>⚠</dt>
                <dd>
                  Address or asset warning. Read its status and source to distinguish a report from
                  a confirmed incident.
                </dd>
              </dl>
            </div>
          )}
          {modal === 'filters' && s && (
            <div className="settings">
              {s.view.walletAddress && !s.rootEventId && !s.view.focusEvents?.length && (
                <label>
                  Minimum transfer value (USD)
                  <input
                    aria-label="Minimum transfer in USD"
                    type="number"
                    min="0"
                    step="any"
                    defaultValue={s.view.minimumUsd ?? 0}
                    onBlur={(e) => {
                      const n = Number(e.target.value);
                      if (!Number.isFinite(n) || n < 0) {
                        e.target.value = String(s.view.minimumUsd ?? 0);
                        return;
                      }
                      if (n === (s.view.minimumUsd ?? 0)) return;
                      setView({ minimumUsd: n });
                      setPlaying(false);
                      setStep(
                        Math.max(
                          0,
                          eventList({ ...s, view: { ...s.view, minimumUsd: n } }).length - 1,
                        ),
                      );
                      setProgress(1);
                    }}
                  />
                </label>
              )}
              {s.view.walletAddress &&
                !s.rootEventId &&
                !s.view.focusEvents?.length &&
                (s.view.minimumUsd ?? 0) > 0 &&
                (() => {
                  const count = walletTransfers(s).filter((e) => usdValue(s, e) === null).length;
                  return (
                    count > 0 && (
                      <button
                        className="outcome-trigger"
                        onClick={() => {
                          const showUnpriced = !s.view.showUnpriced;
                          setView({ showUnpriced });
                          setStep(
                            Math.max(
                              0,
                              eventList({ ...s, view: { ...s.view, showUnpriced } }).length - 1,
                            ),
                          );
                          setProgress(1);
                          setPlaying(false);
                        }}
                      >
                        {s.view.showUnpriced ? 'Hide' : 'Show'} unpriced ({count})
                      </button>
                    )
                  );
                })()}

              {(s.rootEventId ||
                !!s.view.focusEvents?.length ||
                !!s.view.connectionPath?.length) && (
                <label className="switch">
                  <span>Show unrelated transfers and tips</span>
                  <input
                    type="checkbox"
                    checked={
                      s.view.focusEvents?.length || s.view.connectionPath?.length
                        ? !!s.view.showFocusContext
                        : !!s.view.showContext
                    }
                    onChange={(e) =>
                      setView(
                        s.view.focusEvents?.length || s.view.connectionPath?.length
                          ? { showFocusContext: e.target.checked }
                          : { showContext: e.target.checked },
                      )
                    }
                  />
                </label>
              )}
              <label className="switch">
                <span>Group token accounts by owner</span>
                <input
                  type="checkbox"
                  checked={s.view.groupOwners}
                  onChange={(e) => setView({ groupOwners: e.target.checked })}
                />
              </label>
              <label className="switch">
                <span>Collapse verified swap boundaries</span>
                <input
                  type="checkbox"
                  checked={s.view.collapseSwaps}
                  onChange={(e) => setView({ collapseSwaps: e.target.checked })}
                />
              </label>
              <label className="switch">
                <span>Show coordination hypotheses</span>
                <input
                  type="checkbox"
                  checked={s.view.showGroups}
                  onChange={(e) => setView({ showGroups: e.target.checked })}
                />
              </label>
              <label>
                Asset
                <select value={s.view.asset} onChange={(e) => setView({ asset: e.target.value })}>
                  <option value="">All assets</option>
                  {[...new Map(events.map((e) => [e.asset.mint, e.asset])).values()].map((a) => (
                    <option key={a.mint} value={a.mint}>
                      {a.symbol} · {short(a.mint)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="switch">
                Show small transfer and fee labels
                <input
                  type="checkbox"
                  checked={!!s.view.showNoiseLabels}
                  onChange={(e) => setView({ showNoiseLabels: e.target.checked })}
                />
              </label>
              <small className="muted">
                Ordinary routes below $1 in total have quieter labels. Without a price, only native
                charges totalling up to 0.000005 SOL qualify. Select a line to see its amount.
              </small>
              <label className="switch">
                Show network fees
                <input
                  type="checkbox"
                  checked={!!s.view.showFees}
                  onChange={(e) => setView({ showFees: e.target.checked })}
                />
              </label>
              <label className="switch">
                Hide tips
                <input
                  type="checkbox"
                  checked={!!s.view.hideTips}
                  onChange={(e) => setView({ hideTips: e.target.checked })}
                />
              </label>
              <label>
                Apply minimum to
                <select
                  value={s.view.aggregateHours ? 1 : 0}
                  onChange={(e) => setView({ aggregateHours: e.target.value === '1' ? 24 : 0 })}
                >
                  <option value={0}>Each transfer</option>
                  <option value={1}>Total between the same wallets, per asset</option>
                </select>
              </label>
              {!!s.view.aggregateHours && (
                <label>
                  Rolling window (hours)
                  <input
                    type="number"
                    min="1"
                    max="8760"
                    defaultValue={s.view.aggregateHours}
                    onBlur={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isInteger(n) && n >= 1 && n <= 8760)
                        setView({ aggregateHours: n });
                      else e.target.value = String(s.view.aggregateHours);
                    }}
                  />
                </label>
              )}
              <label>
                Hide transfers below (token units)
                <input
                  inputMode="decimal"
                  value={s.view.dust}
                  onChange={(e) => {
                    if (/^\d{0,48}(\.\d{0,32})?$/.test(e.target.value))
                      setView({ dust: e.target.value || '0' });
                  }}
                />
              </label>
              <p className="fine-print">
                {(() => {
                  if (s.view.connectionPath?.length || s.view.focusEvents?.length)
                    return 'The selected movements stay visible. Amount, asset and tip filters apply to surrounding activity.';
                  const { hidden } = screenEvents(contextEvents(s), s.view);
                  return (
                    'Amount, asset and tip filters hide ' +
                    hidden.length +
                    ' movements' +
                    (hidden.length
                      ? ' · ' +
                        assetTotals(hidden)
                          .map(
                            (r) =>
                              formatAmount(String(r.amount), r.asset.decimals, r.asset.decimals) +
                              ' ' +
                              r.asset.symbol,
                          )
                          .join(' + ')
                      : '')
                  );
                })()}
                <br />
                Loaded network fees ·{' '}
                {formatAmount(
                  String(s.transactions.reduce((sum, tx) => sum + BigInt(tx.fee), 0n)),
                  9,
                  9,
                )}{' '}
                SOL. Known priority fees ·{' '}
                {formatAmount(
                  String(s.transactions.reduce((sum, tx) => sum + BigInt(tx.priorityFee ?? 0), 0n)),
                  9,
                  9,
                )}{' '}
                SOL ({s.transactions.filter((t) => t.priorityFee === null).length} unknown).
                Priority fees are included in the network fee. Allocation uses all loaded evidence.
                {!!s.view.focusEvents?.length &&
                  ' Clear graph focus to apply these display filters.'}
              </p>
              {hiddenCount > 0 && (
                <button className="secondary full" onClick={() => setModal('curate')}>
                  View hidden accounts and transactions ({hiddenCount})
                </button>
              )}
              <button
                className="secondary full"
                onClick={() =>
                  (readonly ? setView : boardChange)({
                    positions: {},
                    dust: '0',
                    asset: '',
                    aggregateHours: 0,
                    hideTips: false,
                    showFees: false,
                    showNoiseLabels: false,
                    focusEvents: [],
                  })
                }
              >
                Reset display filters and layout
              </button>
            </div>
          )}
          {modal === 'recent' && (
            <div className="list">
              <button onClick={() => upload.current?.click()}>
                <Upload size={16} /> Import investigation JSON
              </button>
              <button onClick={() => setTrash(!trash)}>
                {trash ? 'Back to investigations' : 'Trash'}
              </button>
              {recent
                .filter((r) => !!r.trashed_at === trash)
                .map((r) => (
                  <div className="recent-item" data-case-id={r.id} key={r.id}>
                    <button disabled={trash} onClick={() => openSaved(r.id)}>
                      {r.title}
                    </button>
                    <small>Revision {r.latest}</small>
                    <div>
                      {!trash && (
                        <>
                          <button
                            onClick={() =>
                              run(async () => {
                                const copy = await post('/traces/' + r.id + '/copy');
                                await openSaved(copy.id);
                              })
                            }
                          >
                            Copy
                          </button>
                          <button
                            onClick={() =>
                              run(async () => {
                                const name = window.prompt('Investigation title', r.title)?.trim();
                                if (!name) return;
                                const next = await api<Snapshot>('/traces/' + r.id, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ revision: r.latest, title: name }),
                                });
                                if (s?.id === r.id) setS(next);
                                setRecent(await api('/traces'));
                              })
                            }
                          >
                            Rename
                          </button>
                          <button
                            onClick={() =>
                              run(async () => {
                                if (await openSaved(r.id)) openExport();
                              })
                            }
                          >
                            Export
                          </button>
                        </>
                      )}
                      <button
                        onClick={() =>
                          run(async () => {
                            await post('/traces/' + r.id + '/trash', { trash: !trash });
                            setRecent(await api('/traces'));
                          })
                        }
                      >
                        {trash ? 'Restore' : 'Move to trash'}
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
          {modal === 'share' && s && (
            <>
              <p className="muted">
                A link includes this revision, model, graph settings and comments. Anyone with the
                link can read it, including the underlying evidence for hidden transfers.
              </p>
              <button className="secondary full" onClick={openExport}>
                <Download size={16} />
                Download report, replay or evidence
              </button>
              <button
                className="primary full"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const link = await post('/traces/' + s.id + '/share');
                    setShares(await api('/traces/' + s.id + '/shares'));
                    await navigator.clipboard.writeText(link.url);
                    setMessage('Read-only link copied');
                  })
                }
              >
                <Link2 size={16} />
                Create & copy read-only link
              </button>
              <div className="list">
                {shares.map((link) => (
                  <div className="share-row" key={link.token}>
                    <span>
                      <input
                        aria-label="Read-only link"
                        readOnly
                        value={location.origin + '/share/' + link.token}
                      />
                      Revision {link.revision} · {link.revoked ? 'Revoked' : 'Active'}
                    </span>
                    {!link.revoked && (
                      <>
                        <button
                          onClick={() =>
                            void run(async () => {
                              await navigator.clipboard.writeText(
                                location.origin + '/share/' + link.token,
                              );
                              setMessage('Link copied');
                            })
                          }
                        >
                          Copy
                        </button>
                        <button
                          onClick={() =>
                            run(async () => {
                              await api('/shares/' + link.token, { method: 'DELETE' });
                              setShares(await api('/traces/' + s.id + '/shares'));
                            })
                          }
                        >
                          Revoke
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {modal === 'export' && s && (
            <>
              <p className="muted">
                {format === 'path-html'
                  ? 'Observed payment, estimates for the selected path and all paths from its source, step by step. Includes a downloadable evidence journal and opens offline.'
                  : format === 'html'
                    ? current
                      ? 'A standalone report for the current replay step. Includes the observed movement, any attribution estimates and the source transactions. Opens offline.'
                      : 'Select a replay step to export its report, or choose another format.'
                    : 'Exports use the saved investigation revision.'}
              </p>
              {activeJob?.kind === 'trace' && (
                <p>Trace in progress. HTML and JSON use saved revision {s.revision}.</p>
              )}
              {format === 'json' && (
                <p>
                  Evidence JSON includes all loaded transactions, including hidden ones, addresses
                  and notes.
                </p>
              )}
              <label>
                Format
                <select value={format} onChange={(e) => setFormat(e.target.value)}>
                  {selectedPath && <option value="path-html">Selected path report · HTML</option>}
                  <option value="html">Payment report · HTML</option>
                  <option value="mp4">MP4 video</option>
                  <option value="webm">WebM video</option>
                  <option value="gif">Animated GIF</option>
                  <option value="png">PNG image</option>
                  <option value="json">Evidence JSON</option>
                </select>
              </label>
              <button
                className="primary full"
                disabled={
                  busy ||
                  syncingTrace ||
                  (!!activeJob && !htmlReport && format !== 'json') ||
                  (htmlReport && !reportEvent)
                }
                onClick={() =>
                  run(async () => {
                    const saved =
                      !dirty && (htmlReport || format === 'json')
                        ? s
                        : activeJob?.kind === 'trace'
                          ? (
                              await api<{ snapshot: Snapshot }>(
                                '/traces/' + s.id + '?revision=' + s.revision,
                              )
                            ).snapshot
                          : await save();
                    if (format === 'json' || htmlReport) {
                      const report = htmlReport;
                      const content = report
                        ? await (
                            await import('./payment-report')
                          ).exportPaymentReport(saved, reportEvent!.id, format === 'path-html')
                        : JSON.stringify(
                            await api('/traces/' + saved.id + '/bundle?revision=' + saved.revision),
                            null,
                            2,
                          );
                      const url = URL.createObjectURL(
                        new Blob([content], {
                          type: report ? 'text/html;charset=utf-8' : 'application/json',
                        }),
                      );
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = report
                        ? `stria-${saved.id}-r${saved.revision}-${format === 'path-html' ? 'path-' : ''}${reportEvent!.signature.slice(0, 8)}.html`
                        : `stria-${saved.id}.json`;
                      a.click();
                      track('export');
                      URL.revokeObjectURL(url);
                    } else {
                      const submitted = await post('/traces/' + s.id + '/export', {
                        format,
                        duration: 12,
                        fps: 15,
                        width: 1280,
                        height: 720,
                      });
                      pendingDownload.current.add(submitted.id);
                      setModal('');
                      setJobs(await api('/traces/' + s.id + '/jobs'));
                    }
                    if (format === 'json' || htmlReport) setModal('');
                  })
                }
              >
                <Download size={16} />
                Export
              </button>
              <div className="list">
                {jobs
                  .filter((j) => j.kind === 'export')
                  .map((j) => (
                    <div className="share-row" key={j.id}>
                      <span>
                        {j.format?.toUpperCase() ?? 'Export'} / revision {j.revision ?? '-'} /{' '}
                        {j.state}
                        {['queued', 'running'].includes(j.state)
                          ? ` / ${j.progress?.progress ?? 0}%`
                          : ''}
                        {j.error ? ` · ${j.error}` : ''}
                      </span>
                      {j.artifact && (
                        <a href={'/api/artifacts/' + j.artifact}>
                          Download {j.format?.toUpperCase()}
                        </a>
                      )}
                      {['queued', 'running'].includes(j.state) && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await post('/jobs/' + j.id + '/cancel');
                              setMessage(
                                'Cancellation requested. Waiting for the current operation to stop.',
                              );
                            })
                          }
                        >
                          Cancel export
                        </button>
                      )}
                      {['failed', 'cancelled'].includes(j.state) && (
                        <button
                          disabled={busy || !!activeJob}
                          onClick={() =>
                            void run(async () => {
                              await post('/jobs/' + j.id + '/resume');
                              setJobs(await api('/traces/' + s.id + '/jobs'));
                            })
                          }
                        >
                          Retry export
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            </>
          )}
          {modal === 'notes' && s && (
            <>
              {!readonly && (
                <button
                  className="primary full"
                  disabled={activeJob?.kind === 'trace'}
                  onClick={addMapNote}
                >
                  <SquarePen size={17} /> Add map note
                </button>
              )}
              <p className="muted">
                Map notes stay on the canvas. Drag a heading to move a note or use its lower right
                corner to resize.
              </p>
              {!readonly && (
                <details>
                  <summary>Add a journal entry without placing it on the map</summary>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        await save();
                        const next = await post('/traces/' + s.id + '/comments', {
                          text: comment,
                          kind: noteType,
                          eventId: s.transactions.some((t) =>
                            t.events.some((e) => e.id === selection),
                          )
                            ? selection
                            : (current?.id ?? null),
                        });
                        setS(next);
                        setComment('');
                      });
                    }}
                  >
                    <label>
                      Evidence type
                      <select value={noteType} onChange={(e) => setNoteType(e.target.value)}>
                        {['Observation', 'Model estimate', 'Hypothesis'].map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </label>
                    <small>
                      {selection &&
                      s.transactions.some((t) => t.events.some((e) => e.id === selection))
                        ? 'Attached to selected transfer'
                        : current
                          ? 'Attached to current transfer'
                          : 'Investigation-wide note'}
                    </small>
                    <label htmlFor="comment">Investigator note</label>
                    <textarea
                      id="comment"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      maxLength={4000}
                      placeholder="Record your interpretation and supporting evidence…"
                    />
                    <button className="primary full" disabled={busy || !comment.trim()}>
                      Save journal entry
                    </button>
                  </form>
                </details>
              )}
              {(s.view.canvasNotes ?? []).map((n) => (
                <div
                  className="comment note-index-card"
                  style={{ borderLeftColor: stripe[noteColor(n)] }}
                  key={n.id}
                >
                  <strong>{n.kind} &middot; on canvas</strong>
                  <p>{n.text}</p>
                  <button
                    onClick={() => {
                      setModal('');
                      noteTools.current?.show(n);
                    }}
                  >
                    Show on map
                  </button>
                </div>
              ))}
              {s.comments
                .filter((c) => !s.view.canvasNotes?.some((n) => n.commentId === c.id))
                .map((c) => (
                  <div className="comment" key={c.id}>
                    <strong>{c.kind ?? 'Investigator note'}</strong>
                    <p>{c.text}</p>
                    {!readonly && (
                      <button
                        disabled={activeJob?.kind === 'trace'}
                        onClick={() => {
                          setModal('');
                          noteTools.current?.place(c);
                        }}
                      >
                        Place on canvas
                      </button>
                    )}
                    {c.eventId && (
                      <button
                        onClick={() => {
                          setSelection(c.eventId!);
                          setModal('');
                        }}
                      >
                        Open evidence
                      </button>
                    )}
                    <small>{new Date(c.createdAt).toLocaleString()}</small>
                  </div>
                ))}
              {!readonly && (
                <details>
                  <summary>Add an address label</summary>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        setS(
                          await post('/traces/' + s.id + '/labels', {
                            address: expandAddress,
                            label: labelName,
                            category: labelCategory,
                            source: labelSource,
                          }),
                        );
                        setMessage('Source-backed label saved');
                      });
                    }}
                  >
                    <label>
                      Address
                      <input
                        value={expandAddress}
                        onChange={(e) => setExpandAddress(e.target.value)}
                      />
                    </label>
                    <label>
                      Label
                      <input value={labelName} onChange={(e) => setLabelName(e.target.value)} />
                    </label>
                    <label>
                      Category
                      <select
                        value={labelCategory}
                        onChange={(e) => setLabelCategory(e.target.value)}
                      >
                        {['wallet', 'cex', 'program', 'bridge', 'tip'].map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Source URL
                      <input
                        type="url"
                        value={labelSource}
                        onChange={(e) => setLabelSource(e.target.value)}
                        required
                      />
                    </label>
                    <button className="secondary full" disabled={busy}>
                      Save label
                    </button>
                  </form>
                </details>
              )}
            </>
          )}
          {modal === 'find' && s && (
            <>
              <label htmlFor="node-search">Address or label</label>
              <input
                id="node-search"
                autoFocus
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
              />
              <div className="list">
                {[
                  ...new Set(
                    events.flatMap((e) => [e.sourceOwner ?? e.source, e.targetOwner ?? e.target]),
                  ),
                ]
                  .filter(
                    (a) =>
                      a.includes(nodeSearch) ||
                      s.labels
                        .find((l) => l.address === a)
                        ?.label.toLowerCase()
                        .includes(nodeSearch.toLowerCase()),
                  )
                  .slice(0, 40)
                  .map((a) => (
                    <button
                      key={a}
                      onClick={() => {
                        setSelection(a);
                        setModal('');
                      }}
                    >
                      <span className="mono">{short(a, 12)}</span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
              </div>
            </>
          )}
          {modal === 'status' && (
            <>
              <div className="facts">
                <div>
                  <span>Network</span>
                  <b>Solana mainnet</b>
                </div>
                <div>
                  <span>Provider</span>
                  <b>{health?.provider ?? 'Unavailable'}</b>
                </div>
                <div>
                  <span>Mode</span>
                  <b>Read-only</b>
                </div>
              </div>
              <details>
                <summary>Usage privacy</summary>
                <p>
                  Stria uses a random browser cookie to count visits, active time, referring
                  domains, feature use and errors for 180 days. Analytics excludes wallet addresses,
                  case contents and note text. Global Privacy Control disables collection.
                </p>
                <label>
                  <input
                    type="checkbox"
                    defaultChecked={document.cookie.split('; ').includes('stria_no_stats=1')}
                    onChange={(e) => {
                      document.cookie =
                        'stria_no_stats=1; Path=/; SameSite=Strict; Max-Age=' +
                        (e.target.checked ? 31536000 : 0);
                    }}
                  />{' '}
                  Exclude this browser from usage analytics
                </label>
              </details>
              {health?.reputation && (
                <details>
                  <summary>Reputation sources</summary>
                  {health.reputation.phishingWallets && (
                    <p>
                      Wallet-specific feeds · {health.reputation.phishingWallets.confirmed}{' '}
                      confirmed · {health.reputation.phishingWallets.reported} complaint only ·{' '}
                      {health.reputation.phishingWallets.research} suspected
                    </p>
                  )}
                  <p>
                    All sources cover {health.reputation.addresses.toLocaleString()} distinct
                    addresses, including tokens and NFTs. Checked{' '}
                    {new Date(health.reputation.checkedAt).toLocaleString()}. The server checks
                    daily.
                  </p>
                  {health.reputation.refreshError && (
                    <p role="status">{health.reputation.refreshError}</p>
                  )}
                  {health.reputation.feeds.map(
                    (f: { source: string; revision: string; url?: string; addresses: number }) => (
                      <p key={f.source}>
                        <a
                          href={f.url ?? 'https://github.com/' + f.source + '/tree/' + f.revision}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {f.source}
                        </a>{' '}
                        · {f.addresses.toLocaleString()}
                      </p>
                    ),
                  )}
                </details>
              )}
              <h3>Program registry</h3>
              <div className="list">
                {health?.programs?.map((p: any) => (
                  <a key={p.address} href={p.source} target="_blank" rel="noreferrer">
                    <span>{p.name}</span>
                    <ExternalLink size={13} />
                  </a>
                ))}
              </div>
              <p className="fine-print">
                Decoder availability does not guarantee every program version is supported. Missing
                fields and reconciliation gaps remain visible.
              </p>
              {jobs
                .filter((j) => ['partial', 'failed', 'cancelled'].includes(j.state))
                .map((j) => (
                  <div className="notice" key={j.id}>
                    <p>{j.error ?? j.state}</p>
                    {!readonly && (
                      <button
                        className="secondary"
                        onClick={() =>
                          run(async () => {
                            await post('/jobs/' + j.id + '/resume');
                            setModal('');
                          })
                        }
                      >
                        Resume task
                      </button>
                    )}
                  </div>
                ))}
            </>
          )}
          {modal === 'revisions' && s && (
            <div className="list">
              {revisions.map((r) => (
                <button
                  key={r.revision}
                  onClick={() =>
                    run(async () => {
                      const data = await api('/traces/' + s.id + '?revision=' + r.revision);
                      setS(data.snapshot);
                      setModal('');
                      setMessage('Historical revision opened. Reload latest before editing.');
                    })
                  }
                >
                  <span>Revision {r.revision}</span>
                  <small>{new Date(r.created_at).toLocaleString()}</small>
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
  return <TokenMarkets transactions={s?.transactions}>{workspace}</TokenMarkets>;
}
function Logo() {
  return (
    <svg className="logo" width="29" height="29" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M2 18h5c6 0 6-13 13-13h10M2 23h6c7 0 7-13 14-13h8M2 28h7c7 0 7-13 14-13h7"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

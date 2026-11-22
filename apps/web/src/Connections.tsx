import { swapLegs } from './swap-legs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { calculate } from '../../../packages/core/trace';
import {
  findConnections,
  defaultConnectionIntermediaries,
  maxConnectionIntermediaries,
  sender,
  recipient,
  type Connection,
} from '../../../packages/core/connections';
import { short, formatAmount, type Snapshot } from '../../../packages/core/types';
import { post } from './api';
import { parseSearch } from '../../../packages/core/search';
export function Connections({
  s,
  initial,
  historyBlocked,
  loaded,
  apply,
}: {
  s: Snapshot | null;
  initial: string[];
  historyBlocked: boolean;
  loaded: (s: Snapshot) => void;
  apply: (ids: string[], fresh: boolean) => void;
}) {
  const [fresh] = useState(!s);
  const [fields, setFields] = useState(initial.length >= 2 ? initial : ['', '']),
    [editSearch, setEditSearch] = useState(true),
    [depth, setDepth] = useState(defaultConnectionIntermediaries),
    [ordered, setOrdered] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [pick, setPick] = useState<Connection | null>(null),
    [query, setQuery] = useState<string[] | null>(null);
  const active = useRef(false);
  const previousResult = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const dates = useMemo(() => s?.transactions.flatMap((t) => (t.time ? [t.time] : [])) ?? [], [s]);
  const date = (t: number) => new Date(t * 1000).toISOString().slice(0, 10),
    now = Date.now() / 1000;
  const [start, S] = useState(
      date(dates.length ? dates.reduce((a, b) => Math.min(a, b), Infinity) : now - 7 * 86400),
    ),
    [end, E] = useState(date(dates.length ? dates.reduce((a, b) => Math.max(a, b), 0) : now));
  function validate() {
    const a = fields.map((v) => parseSearch(v.trim()));
    if (
      a.some((v) => v.kind !== 'wallet') ||
      new Set(a.map((v) => v.value)).size !== a.length ||
      !start ||
      !end ||
      start > end
    )
      throw Error('Enter distinct wallets and a valid UTC period.');
    return a.map((v) => v.value);
  }
  async function search(fetchHistory: boolean) {
    setError('');
    setPick(null);
    setBusy(true);
    try {
      const a = validate();
      if (!s || fetchHistory) {
        const next = await post<Snapshot>((s ? '/traces/' + s.id : '') + '/connections/history', {
          addresses: a,
          start,
          end,
          revision: s?.revision,
          maxIntermediaries: depth,
          expand: fetchHistory,
        });
        if (!active.current) return;
        loaded(next);
      }
      setQuery(a);
      setEditSearch(false);
    } catch (e) {
      if (active.current) setError(String(e));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  const results = useMemo(
    () =>
      query && s
        ? findConnections(
            s,
            query,
            ordered,
            Date.parse(start) / 1000,
            Date.parse(end) / 1000 + 86399,
            depth,
          )
        : null,
    [query, s, ordered, start, end, depth],
  );
  const routePreviews = useMemo(() => {
    const sameWallets = new Map<string, Connection[]>();
    for (const route of results?.routes ?? []) {
      const key = route.wallets.join('>');
      const siblings = sameWallets.get(key);
      if (siblings) siblings.push(route);
      else sameWallets.set(key, [route]);
    }
    const preview = new Map<Connection, Connection['events'][number]>();
    for (const siblings of sameWallets.values()) {
      const frequency = new Map<string, number>();
      for (const r of siblings)
        for (const e of r.events) frequency.set(e.id, (frequency.get(e.id) ?? 0) + 1);
      for (const r of siblings) {
        // Parallel swaps often share the first two transfers and the cash-out.
        // Surface the operation that best distinguishes this candidate.
        const initial = r.events.length > 2 ? r.events[1] : r.events[r.events.length - 1];
        preview.set(
          r,
          r.events.reduce(
            (best, e) => (frequency.get(e.id)! < frequency.get(best.id)! ? e : best),
            initial,
          ),
        );
      }
    }
    return preview;
  }, [results]);
  const legLabels = useMemo(() => {
    if (!s || !pick) return new Map<string, string>();
    const sigs = new Set(pick.events.map((e) => e.signature));
    return new Map(
      s.transactions
        .filter((t) => sigs.has(t.signature))
        .flatMap((t) =>
          [...swapLegs(t)].map(
            ([id, leg]) => [id, 'Swap ' + leg.side + ' · ' + leg.action.protocol] as const,
          ),
        ),
    );
  }, [s?.transactions, pick]);
  const estimates = useMemo(() => {
    if (!s || !pick || pick.events.length < 2) return null;
    const first = pick.events[0],
      last = pick.events.at(-1)!;
    const permitted = new Set(pick.events.map((e) => e.id));
    return (['LIFO', 'FIFO', 'HAIRCUT'] as const).map((model) => {
      const r = calculate(
        { ...s, model, rootEventId: first.id, rootAmount: first.amount },
        last.id,
        permitted,
      ).allocations[last.id];
      return (
        model +
        ' ' +
        (r
          ? formatAmount(r.amount, last.asset.decimals, last.asset.decimals) +
            ' ' +
            last.asset.symbol +
            (r.status === 'uncertain' ? ' (uncertain)' : '')
          : 'unknown')
      );
    });
  }, [s, pick]);
  const depthControl = (
    <label>
      Maximum depth between selected wallets
      <select
        disabled={busy}
        aria-label="Maximum intermediaries per segment"
        value={depth}
        onChange={(e) => {
          setDepth(Number(e.target.value));
          setPick(null);
        }}
      >
        {Array.from({ length: maxConnectionIntermediaries + 1 }, (_, n) => (
          <option key={n} value={n}>
            {n === 0
              ? '1 hop · direct transfer'
              : (n + 1) + ' hops · ' + n + (n === 1 ? ' intermediary' : ' intermediaries')}
          </option>
        ))}
      </select>
    </label>
  );
  if (pick)
    return (
      <section className="settings connection-search connection-evidence">
        <div className="connection-actions">
          <button
            onClick={() => {
              setPick(null);
              requestAnimationFrame(() =>
                document.getElementById('connection-result-' + previousResult.current)?.focus(),
              );
            }}
          >
            ← Back to results
          </button>{' '}
          <button
            className="primary"
            onClick={() =>
              apply(
                pick.events.map((e) => e.id),
                fresh,
              )
            }
          >
            Add path to map
          </button>
        </div>
        <h3 id="path-evidence">Path evidence</h3>
        <div className="path-sketch">
          {pick.wallets.map((a, i) => (
            <span key={a} title={a}>
              {i > 0 && ' → '}
              {short(a)}
            </span>
          ))}
        </div>
        {pick.events.map((e) => (
          <p key={e.id}>
            <strong>
              {e.kind === 'unwrap' ? 'Unwrap WSOL → SOL' : (legLabels.get(e.id) ?? 'Transfer')}
            </strong>
            <br />
            {short(sender(e))} → {short(recipient(e))} ·{' '}
            {formatAmount(e.amount, e.asset.decimals, e.asset.decimals)} {e.asset.symbol}
            <br />
            <a href={'https://solscan.io/tx/' + e.signature} target="_blank" rel="noreferrer">
              {short(e.signature)} ·{' '}
              {e.time ? new Date(e.time * 1000).toISOString() : 'Slot ' + e.slot}
            </a>
          </p>
        ))}
        {estimates && (
          <p>Estimated from the first transfer through this path: {estimates.join(' · ')}</p>
        )}
      </section>
    );
  return (
    <section className="settings connection-search">
      {editSearch && (
        <>
          <label>Wallets</label>
          {fields.map((v, i) => (
            <input
              key={i}
              disabled={busy}
              aria-label={'Wallet ' + (i + 1)}
              value={v}
              onChange={(e) => {
                setFields(fields.map((x, j) => (i === j ? e.target.value : x)));
                setQuery(null);
                setPick(null);
              }}
            />
          ))}
          {fields.length > 2 && (
            <button
              disabled={busy}
              onClick={() => {
                setFields(fields.slice(0, -1));
                setQuery(null);
                setPick(null);
              }}
            >
              Remove last wallet
            </button>
          )}
          {fields.length < 6 && (
            <button disabled={busy} onClick={() => setFields([...fields, ''])}>
              + Wallet
            </button>
          )}
          <select
            disabled={busy}
            aria-label="Route mode"
            value={ordered ? 'ordered' : 'any'}
            onChange={(e) => {
              setOrdered(e.target.value === 'ordered');
              setPick(null);
            }}
          >
            <option value="any">Any pair · both directions</option>
            <option value="ordered">In the order entered</option>
          </select>
          {depthControl}
          <label>
            From (UTC)
            <input
              disabled={busy}
              type="date"
              value={start}
              onChange={(e) => {
                S(e.target.value);
                setPick(null);
              }}
            />
          </label>
          <label>
            Through (UTC)
            <input
              disabled={busy}
              type="date"
              value={end}
              onChange={(e) => {
                E(e.target.value);
                setPick(null);
              }}
            />
          </label>
          <button className="primary" disabled={busy} onClick={() => search(false)}>
            Find paths
          </button>
        </>
      )}
      {!editSearch && results && (
        <>
          <button onClick={() => setEditSearch(true)}>Change wallets or dates</button>
          {depthControl}
        </>
      )}
      {s && (
        <button disabled={busy || historyBlocked} onClick={() => search(true)}>
          {historyBlocked
            ? 'Waiting for the case to finish saving or tracing'
            : 'Load more evidence'}
        </button>
      )}
      {s && (
        <small>
          {depth > 0
            ? 'Each load checks up to 4 wallet histories, including reachable intermediaries, with up to 25 transactions per wallet.'
            : 'Each load checks up to 4 selected wallets with up to 25 transactions per wallet.'}{' '}
          Paths depend on the history loaded.
        </small>
      )}
      {busy && <p role="status">Checking history…</p>}
      {error && <p role="alert">{error}</p>}
      {!editSearch && results && s && (
        <>
          <p>
            {results.routes.length} candidate paths in loaded evidence ·{' '}
            {depth === 0
              ? 'direct only'
              : 'up to ' +
                depth +
                (depth === 1 ? ' intermediary' : ' intermediaries') +
                (ordered && fields.length > 2 ? ' per segment' : '')}
            {results.limited && ' · Search limit reached. Narrow the period or reduce depth.'}
          </p>
          {query?.map((a) => {
            const c = s.coverage.find(
              (c) =>
                c.address === a &&
                c.fromTime === Date.parse(start) / 1000 &&
                c.toTime === Date.parse(end) / 1000 + 86399,
            );
            return (
              <small key={a}>
                {short(a)} · {c ? c.reason : 'Full period unverified'}
              </small>
            );
          })}
          <div className="path-results">
            {results.routes.map((r, i) => {
              const leg = routePreviews.get(r)!;
              return (
                <button
                  key={i}
                  id={'connection-result-' + i}
                  onClick={() => {
                    previousResult.current = i;
                    setPick(r);
                    requestAnimationFrame(() =>
                      document
                        .getElementById('path-evidence')
                        ?.closest('dialog')
                        ?.scrollTo({ top: 0 }),
                    );
                  }}
                >
                  <b>{r.wallets.map((a) => short(a)).join(' → ')}</b>
                  <small>
                    {formatAmount(leg.amount, leg.asset.decimals, 6)} {leg.asset.symbol} ·{' '}
                    {short(leg.signature)} · {r.events.length}{' '}
                    {r.events.length === 1 ? 'movement' : 'movements'}
                  </small>
                </button>
              );
            })}
          </div>
          {results.common.length > 0 && (
            <details>
              <summary>Shared recipients ({results.common.length})</summary>
              {results.common.map(([a, owners]) => (
                <p key={a}>
                  {[...owners].map((v) => short(v)).join(', ')} → {short(a)}
                </p>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}

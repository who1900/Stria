import { fundOutcome, models } from '../../../packages/core/outcome';
import { useMemo, useState } from 'react';
import {
  commonRecipients,
  follows,
  transfers,
  sender,
  recipient,
  assetTotals,
  returnRoutes,
  type Seed,
} from '../../../packages/core/flow-analysis';
import { accountLabel, bridgeDestination } from '../../../packages/core/entities';
import {
  SOL,
  formatAmount,
  short,
  ordered,
  type Event,
  type Snapshot,
} from '../../../packages/core/types';
import { BridgeReceipt } from './BridgeReceipt';

const amt = (e: Event) =>
  formatAmount(e.amount, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
const when = (e: Event) =>
  e.time === null
    ? 'Slot ' + e.slot
    : new Date(e.time * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
export function FlowAnalysis({
  s,
  load,
  configure,
  focus,
  busy,
  readonly,
  lookup,
  expand,
}: {
  s: Snapshot;
  expand: (wallet: string) => void;
  load: (q: string) => void;
  configure: (inputs: string[]) => void;
  focus: (events: Event[]) => void;
  lookup: (address: string) => void;
  busy: boolean;
  readonly: boolean;
}) {
  const moves = useMemo(() => transfers(s), [s.transactions]);
  const root = moves.find((e) => e.id === s.rootEventId) ?? moves[0];
  const [tab, setTab] = useState('Paths'),
    [query, setQuery] = useState(''),
    [choice, setChoice] = useState(''),
    [wallet, setWallet] = useState(root ? recipient(root) : ''),
    [until, setUntil] = useState(String(s.cutoffSlot)),
    [skip, setSkip] = useState(false),
    [limit, setLimit] = useState(20);
  const inputs = s.view.comparisonInputs ?? [];
  const wallets = useMemo(
    () => [...new Set(moves.flatMap((e) => [sender(e), recipient(e)]))],
    [moves],
  );
  const name = (id: string) => accountLabel(s, id)?.label ?? short(id, 7);
  const seeds: Seed[] = inputs.flatMap<Seed>((id) => {
    const e = moves.find((e) => e.id === id);
    if (e) return [{ address: recipient(e), anchor: e }];
    if (s.transactions.some((t) => t.signature === id)) return [];
    return [{ address: id }];
  });
  const common = useMemo(
    () => commonRecipients(s, seeds),
    [s.transactions, s.labels, s.view.comparisonInputs],
  );
  const matches = common.filter(
    (c) =>
      !skip || !['cex', 'bridge', 'program'].includes(accountLabel(s, c.address)?.category ?? ''),
  );
  const bounded = moves.filter((e) => e.slot <= Number(until));
  const routes = useMemo(() => returnRoutes(s, bounded, wallet), [moves, until, wallet, s.labels]);
  const atCutoff = useMemo(() => {
    if (tab !== 'Returns' || !s.rootEventId) return;
    const transactions = s.transactions.filter((t) => t.slot <= Number(until));
    if (!transactions.some((t) => t.events.some((e) => e.id === s.rootEventId))) return;
    return fundOutcome({ ...s, transactions, cutoffSlot: Number(until) });
  }, [s, until, tab]);
  const serviceMeetings = useMemo(() => {
    const meetings = new Map<string, Map<number, { event: Event; outputs: Event[] }>>();
    for (const tx of ordered(s.transactions).filter((t) => !t.failed))
      for (const a of tx.actions) {
        if (!a.swap) continue;
        const input = tx.events.find((e) => a.swap!.input.includes(e.id));
        const outputs = tx.events.filter(
          (e) => a.swap!.output.includes(e.id) && recipient(e) === a.swap!.owner,
        );
        if (!input || outputs.length !== 1 || outputs[0].kind !== 'transfer') continue;
        seeds.forEach((seed, i) => {
          if (a.swap!.owner !== seed.address || (seed.anchor && !follows(seed.anchor, input)))
            return;
          const group = meetings.get(a.protocol) ?? new Map();
          if (!group.has(i)) group.set(i, { event: input, outputs });
          meetings.set(a.protocol, group);
        });
      }
    return [...meetings].filter(([, group]) => seeds.length >= 2 && group.size === seeds.length);
  }, [s.transactions, s.view.comparisonInputs]);
  const row = (e: Event) => (
    <div className="flow-row" key={e.id}>
      <span title={sender(e) + ' → ' + recipient(e)}>
        {name(sender(e))} → {name(recipient(e))}
      </span>
      <b>{amt(e)}</b>
      <small>
        {when(e)} ·{' '}
        <a
          href={'https://explorer.solana.com/tx/' + e.signature}
          target="_blank"
          rel="noreferrer"
          title={e.signature}
        >
          Transaction ↗
        </a>
      </small>
    </div>
  );
  const add = (id: string) => {
    if (id && !inputs.includes(id) && inputs.length < 12) configure([...inputs, id]);
    setChoice('');
  };
  const sponsors = seeds.map(({ address }) => {
    const firstTx = ordered(s.transactions).find(
      (t) =>
        t.events.some((e) => [sender(e), recipient(e)].includes(address)) ||
        t.balances.some((b) => b.owner === address || b.account === address),
    );
    const payer = firstTx?.events.find((e) => e.kind === 'fee' && e.path === 'fee');
    const scan = s.funding?.find((f) => f.address === address);
    return {
      address,
      payer,
      scan,
      first:
        scan?.event ?? moves.find((e) => e.asset.mint === SOL.mint && recipient(e) === address),
    };
  });
  const shared = (address: string, key: 'payer' | 'first') =>
    new Set(sponsors.filter((r) => r[key] && sender(r[key]!) === address).map((r) => r.address))
      .size;
  const scope = (
    <label>
      Wallet
      <select value={wallet} onChange={(e) => setWallet(e.target.value)}>
        {wallets.map((id) => (
          <option key={id} value={id}>
            {name(id)} · {id}
          </option>
        ))}
      </select>
    </label>
  );
  const totals = (ev: Event[]) =>
    assetTotals(ev)
      .map(
        ({ asset, amount }) =>
          formatAmount(String(amount), asset.decimals, asset.decimals) + ' ' + asset.symbol,
      )
      .join(' + ') || '0';
  return (
    <div className="flow-analysis">
      <nav aria-label="Analysis view">
        {['Paths', 'Funding', 'Returns', 'Timeline', 'Destinations'].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <small>
        Loaded evidence · {s.transactions.length} transactions · through slot {s.cutoffSlot}.{' '}
        {s.coverage.filter((c) => c.status === 'partial').length} partial history windows.
      </small>
      {(tab === 'Paths' || tab === 'Funding') && (
        <>
          <label>
            Comparison sources
            <select
              value={choice}
              disabled={inputs.length >= 12}
              onChange={(e) => add(e.target.value)}
            >
              <option value="">Add a loaded wallet or transfer…</option>
              <optgroup label="Wallets">
                {wallets
                  .filter((id) => !inputs.includes(id))
                  .map((id) => (
                    <option key={id} value={id}>
                      {name(id)} · {id}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Start at receipt of a transfer">
                {moves
                  .filter((e) => !inputs.includes(e.id))
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {amt(e)} → {name(recipient(e))} · {short(e.signature)} · {e.path}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          {!readonly && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                load(query.trim());
              }}
            >
              <label>
                Load wallets or transactions
                <textarea
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Addresses or signatures, one per line"
                />
              </label>
              <button className="secondary" disabled={busy || !query.trim() || inputs.length >= 12}>
                Load evidence
              </button>
              <small>
                Paste up to 12 sources. Each wallet adds up to 20 transactions through the cutoff.
              </small>
            </form>
          )}
          {inputs.map((id) => {
            const tx = s.transactions.find((t) => t.signature === id),
              e = moves.find((e) => e.id === id);
            return (
              <div key={id} className="flow-source">
                <span>{e ? amt(e) + ' → ' + name(recipient(e)) : name(id)}</span>
                <button
                  aria-label={'Remove ' + id}
                  onClick={() => configure(inputs.filter((v) => v !== id))}
                >
                  ×
                </button>
                {tx && (
                  <label>
                    Choose the receipt to follow
                    <select
                      value=""
                      onChange={(e) =>
                        configure([...new Set(inputs.map((v) => (v === id ? e.target.value : v)))])
                      }
                    >
                      <option value="">Choose transfer…</option>
                      {moves
                        .filter((e) => e.signature === id)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {amt(e)} → {name(recipient(e))}
                          </option>
                        ))}
                    </select>
                    {!moves.some((e) => e.signature === id) && (
                      <small>No decoded wallet transfer.</small>
                    )}
                  </label>
                )}
              </div>
            );
          })}
        </>
      )}
      {tab === 'Paths' && (
        <>
          <p>
            Follow observed transfers in time order. A path can include a change of asset. A shared
            recipient alone does not establish common ownership. Paths stop at labelled service
            boundaries. Transfers in the same slot with unknown execution order cannot establish a
            hop.
          </p>
          <label className="switch">
            Skip service recipients
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          </label>
          {serviceMeetings.map(([protocol, group]) => (
            <section key={protocol}>
              <strong>Shared swap service · {protocol}</strong>
              <small>
                Each selected wallet has a decoded swap with a single verified output to its owner.
              </small>
              {[...group.values()].map(({ event }) => row(event))}
              <button
                className="secondary"
                onClick={() =>
                  configure([...new Set([...group.values()].map((g) => g.outputs[0].id))])
                }
              >
                Compare paths after these swaps
              </button>
            </section>
          ))}
          {seeds.length < 2 ? (
            <p>Choose at least two sources.</p>
          ) : !matches.length ? (
            <p>No common recipient found in loaded transfers.</p>
          ) : (
            matches.slice(0, limit).map((c, i) => (
              <details key={c.address} open={i === 0}>
                <summary>
                  {i === 0 ? 'First shared recipient' : 'Also reached'} · {name(c.address)}
                </summary>
                {c.paths.map((p, j) => (
                  <section key={j}>
                    <strong>From {name(seeds[j].address)}</strong>
                    {p.map(row)}
                  </section>
                ))}
                <button className="secondary" onClick={() => focus(c.paths.flat())}>
                  Show paths on graph
                </button>
              </details>
            ))
          )}
        </>
      )}
      {tab === 'Paths' && matches.length > limit && (
        <button className="secondary" onClick={() => setLimit(limit + 20)}>
          More recipients ({matches.length - limit})
        </button>
      )}
      {tab === 'Funding' && (
        <>
          {!seeds.length && <p>Choose wallets to compare their funding and fee payers.</p>}
          {sponsors.map(({ address, payer, scan, first }, i) => {
            return (
              <section key={i}>
                <h3>{name(address)}</h3>
                <small>
                  {scan?.complete
                    ? 'Oldest-first funding check'
                    : 'Earliest SOL funding in loaded evidence'}
                </small>
                {first ? row(first) : <p>No decoded incoming SOL transfer.</p>}
                <small>Fee payer on earliest loaded activity</small>
                {payer ? (
                  <>
                    <span title={payer.source}>{name(payer.source)}</span>
                    <small>
                      {when(payer)} ·{' '}
                      <a
                        target="_blank"
                        rel="noreferrer"
                        href={'https://explorer.solana.com/tx/' + payer.signature}
                      >
                        Fee evidence ↗
                      </a>
                    </small>
                  </>
                ) : (
                  <p>Unknown</p>
                )}
                {first && shared(sender(first), 'first') > 1 && (
                  <b>Same SOL funder for {shared(sender(first), 'first')} selected wallets</b>
                )}
                {payer && shared(payer.source, 'payer') > 1 && (
                  <b>Same fee payer for {shared(payer.source, 'payer')} selected wallets</b>
                )}
                {!readonly && !scan?.complete && (
                  <button className="secondary" disabled={busy} onClick={() => lookup(address)}>
                    {scan?.cursor ? 'Continue SOL search' : 'Check oldest SOL funding'}
                  </button>
                )}
              </section>
            );
          })}
        </>
      )}
      {tab === 'Returns' && (
        <>
          {scope}
          <label>
            Through slot
            <input
              type="number"
              min="0"
              max={s.cutoffSlot}
              value={until}
              onChange={(e) =>
                setUntil(String(Math.min(s.cutoffSlot, Math.max(0, Number(e.target.value)))))
              }
            />
          </label>
          <p>
            Sent · {totals(bounded.filter((e) => sender(e) === wallet))}
            <br />
            Received · {totals(bounded.filter((e) => recipient(e) === wallet))}
            <br />
            Received via return paths · {totals(routes.returns)}
          </p>
          <small>
            Observed wallet transfers. Repeated movements count toward turnover. Net sent below
            includes all incoming transfers in the loaded interval.
          </small>
          {assetTotals(bounded.filter((e) => sender(e) === wallet || recipient(e) === wallet)).map(
            ({ asset }) => {
              const net = bounded
                .filter((e) => e.asset.id === asset.id)
                .reduce(
                  (n, e) =>
                    n +
                    (sender(e) === wallet
                      ? BigInt(e.amount)
                      : recipient(e) === wallet
                        ? -BigInt(e.amount)
                        : 0n),
                  0n,
                );
              return (
                <b key={asset.id}>
                  Net sent · {formatAmount(String(net), asset.decimals, asset.decimals)}{' '}
                  {asset.symbol}
                </b>
              );
            },
          )}
          {atCutoff && (
            <section>
              <h3>Estimated balance outside this wallet</h3>
              <small>
                Selected origin only, at slot {until}. Totals include located balances at other
                accounts and services. Fees, burns and unlocated amounts are shown separately in
                Fund outcome.
              </small>
              {atCutoff.totals.map(({ asset, missing }) => (
                <div key={asset.id}>
                  <b>{asset.symbol}</b>
                  {models.map((m) => {
                    const outside = atCutoff.holdings.filter(
                      (r) =>
                        r.asset.id === asset.id &&
                        r.owner !== wallet &&
                        r.account !== wallet &&
                        !['Network fees', 'Burned', 'Withheld fees', 'Tip account'].includes(
                          r.category,
                        ),
                    );
                    const sum = outside.reduce((n, r) => n + r.values[m], 0n);
                    return (
                      <div key={m}>
                        {m} · {formatAmount(String(sum), asset.decimals, asset.decimals)}{' '}
                        {asset.symbol}
                        {outside.some((r) => r.uncertain.has(m)) ? ' · incomplete evidence' : ''}
                        {missing[m] > 0n
                          ? ' · unlocated ' +
                            formatAmount(String(missing[m]), asset.decimals, asset.decimals)
                          : ''}
                      </div>
                    );
                  })}
                </div>
              ))}
            </section>
          )}
          {routes.events.length > 0 ? (
            <>
              <button className="secondary" onClick={() => focus(routes.events)}>
                Show return branches on graph
              </button>
              <ol className="return-timeline">
                {routes.events.map((e) => (
                  <li key={e.id}>
                    <small>
                      {sender(e) === wallet
                        ? 'Sent from wallet'
                        : recipient(e) === wallet
                          ? 'Returned to wallet'
                          : 'Intermediate hop'}
                    </small>
                    {row(e)}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p>No chronological return path in this interval.</p>
          )}
        </>
      )}
      {tab === 'Timeline' && (
        <>
          {scope}
          <table className="flow-lanes">
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Received</th>
                <th>Sent</th>
              </tr>
            </thead>
            <tbody>
              {moves
                .filter((e) => sender(e) === wallet || recipient(e) === wallet)
                .map((e) => (
                  <tr key={e.id}>
                    <th title={when(e)}>
                      {e.time === null ? 'Slot ' + e.slot : when(e).slice(0, 19)}
                    </th>
                    {['in', 'out'].map((dir) => (
                      <td key={dir}>
                        {(dir === 'in' ? recipient(e) === wallet : sender(e) === wallet) && (
                          <button onClick={() => focus([e])}>
                            {amt(e)}
                            <small>{name(dir === 'in' ? sender(e) : recipient(e))}</small>
                          </button>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      )}
      {tab === 'Destinations' && (
        <>
          {scope}
          <p>
            Counterparties ranked by total received from this wallet within each asset. Expand for
            the transaction evidence.
          </p>
          {assetTotals(moves.filter((e) => sender(e) === wallet)).map(({ asset }) => {
            const groups = new Map<string, { amount: bigint; events: Event[] }>();
            for (const e of moves.filter((e) => sender(e) === wallet && e.asset.id === asset.id)) {
              const key = recipient(e),
                g = groups.get(key) ?? { amount: 0n, events: [] };
              g.amount += BigInt(e.amount);
              g.events.push(e);
              groups.set(key, g);
            }
            return (
              <section key={asset.id}>
                <h3>{asset.symbol}</h3>
                {[...groups]
                  .sort((a, b) =>
                    a[1].amount > b[1].amount ? -1 : a[1].amount < b[1].amount ? 1 : 0,
                  )
                  .map(([address, g]) => {
                    const label = accountLabel(s, address);
                    return (
                      <details key={address}>
                        <summary>
                          {name(address)} ·{' '}
                          {formatAmount(String(g.amount), asset.decimals, asset.decimals)}{' '}
                          {asset.symbol}
                        </summary>
                        <small>{address}</small>
                        {label && (
                          <a href={label.source} target="_blank" rel="noreferrer">
                            {label.category === 'cex' ? 'Exchange boundary' : 'Address label'} ·{' '}
                            {label.label} ↗
                          </a>
                        )}
                        {g.events.map(row)}
                        {label?.category === 'cex' && (
                          <p>
                            Tracing ends at this exchange address. The credited customer and
                            subsequent withdrawals are unknown.
                          </p>
                        )}
                        {!readonly &&
                          s.rootEventId &&
                          !label?.category?.match(/^(cex|program|bridge|tip)$/) && (
                            <button onClick={() => expand(address)}>Follow outflows</button>
                          )}
                        <button onClick={() => focus(g.events)}>Show transfers on graph</button>
                      </details>
                    );
                  })}
              </section>
            );
          })}
          {s.transactions
            .filter((t) => !t.failed)
            .flatMap((t) => t.actions)
            .filter((a) => a.bridge)
            .map((a) => (
              <section key={a.id}>
                <h3>{a.protocol} · bridge</h3>
                <p>
                  Source executed on Solana → {bridgeDestination(a).name}. Destination receipt
                  unverified in this snapshot.
                </p>
                <a
                  href={'https://explorer.solana.com/tx/' + a.signature}
                  target="_blank"
                  rel="noreferrer"
                >
                  Source transaction ↗
                </a>
                {!readonly && a.protocol.toLowerCase().includes('debridge') && (
                  <BridgeReceipt traceId={s.id} action={a} />
                )}
              </section>
            ))}
        </>
      )}
    </div>
  );
}

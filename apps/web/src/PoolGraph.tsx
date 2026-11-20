import { useState } from 'react';
import { ArrowRight, ArrowUpRight, GitBranch } from 'lucide-react';
import { formatAmount, short } from '../../../packages/core/types';
import { withdrawalWindow, type PoolMovement } from '../../../packages/core/liquidity';

function Account({ id }: { id: string }) {
  return (
    <a
      href={'https://explorer.solana.com/address/' + id}
      target="_blank"
      rel="noreferrer"
      title={id}
    >
      {short(id, 7)} ↗
    </a>
  );
}
export function PoolGraph({
  items,
  back,
  inspect,
}: {
  items: PoolMovement[];
  back: () => void;
  inspect: (id: string) => void;
}) {
  const [selected, setSelected] = useState(items.length - 1);
  const index = Math.min(selected, items.length - 1),
    item = items[index],
    migration = item.kind === 'migration',
    window = withdrawalWindow(items, index);
  return (
    <main className="pool-workspace">
      <article className="pool-sheet">
        <header>
          <div>
            <small>
              {item.action.protocol} · slot {item.slot}
            </small>
            <h2>
              {migration
                ? 'Verified pool migration'
                : window.large
                  ? 'Large liquidity withdrawal'
                  : 'Liquidity withdrawal'}
            </h2>
          </div>
          <button className="secondary" onClick={back}>
            <GitBranch size={14} /> Transfer graph
          </button>
        </header>
        {items.length > 1 && (
          <label>
            Pool event
            <select value={index} onChange={(e) => setSelected(Number(e.target.value))}>
              {items.map((m, i) => (
                <option key={m.action.id} value={i}>
                  {m.kind} · {short(m.pool)} · slot {m.slot}
                </option>
              ))}
            </select>
          </label>
        )}
        <p>
          {migration
            ? 'The bonding curve funded both reserve vaults in a new PumpSwap pool.'
            : window.large
              ? 'At least 20% of each reserve was withdrawn within five minutes in the loaded evidence.'
              : 'An LP-token burn and two outgoing reserve transfers confirm this withdrawal.'}
        </p>
        <div className="pool-route" aria-label="Direction of liquidity movement">
          <div>
            <small>{migration ? 'Bonding curve' : 'Source pool'}</small>
            <Account id={item.pool} />
          </div>
          <ArrowRight aria-hidden="true" />
          <div>
            <small>{migration ? 'New PumpSwap pool' : 'Withdrawing account'}</small>
            <Account id={item.destination} />
          </div>
        </div>
        {item.legs.map((l, i) => {
          const e = l.receipt,
            asset = e.asset;
          const amt = (n: string) => formatAmount(n, asset.decimals, asset.decimals);
          const unit = l.sourceMint === 'SOL' ? 'SOL' : asset.symbol;
          return (
            <section className="pool-leg" key={e.id}>
              <h3>
                <a
                  title={asset.mint}
                  href={'https://explorer.solana.com/address/' + asset.mint}
                  target="_blank"
                  rel="noreferrer"
                >
                  {asset.symbol}
                </a>
              </h3>
              <div className="pool-values">
                <div>
                  <small>Left {migration ? 'curve' : 'vault'}</small>
                  <b>
                    {amt(l.sourceAmount)} {unit}
                  </b>
                </div>
                <ArrowRight size={16} />
                <div>
                  <small>{migration ? 'Received by new vault' : 'Received by token account'}</small>
                  <b>
                    {amt(e.amount)} {asset.symbol}
                  </b>
                </div>
              </div>
              <small>
                Receiving account · <Account id={e.target} />
              </small>
              {!migration && e.targetOwner && (
                <small>
                  Recipient owner · <Account id={e.targetOwner} />
                </small>
              )}
              {l.redeemed && (
                <small>
                  Redeemed as {amt(l.redeemed.amount)} SOL · <Account id={l.redeemed.target} />{' '}
                  <button className="pool-inspect" onClick={() => inspect(l.redeemed!.id)}>
                    Ix {l.redeemed.path} ↗
                  </button>
                </small>
              )}
              {l.before !== undefined && (
                <small>
                  Reserve before withdrawal · {amt(l.before)} {asset.symbol}
                  {window.bps[i] !== null
                    ? ' · ' +
                      (window.bps[i]! / 100).toFixed(2) +
                      '% removed' +
                      (window.group.length > 1
                        ? ' over ' + window.group.length + ' withdrawals'
                        : '')
                    : ''}
                </small>
              )}
              {l.sourceMint === 'SOL' && item.migrationFee && (
                <small>Protocol migration fee · {amt(item.migrationFee)} SOL</small>
              )}
              {l.onward.map((x) => (
                <div className="pool-follow" key={x.id}>
                  <span>
                    {x.source === l.vault ? 'Then sent' : 'Then received'} ·{' '}
                    <b>
                      {amt(x.amount)} {asset.symbol}
                    </b>{' '}
                    {x.source === l.vault ? 'to' : 'from'}{' '}
                    {x.target === item.boostVault ? 'boost vault ' : ''}
                    <Account id={x.source === l.vault ? x.target : x.source} />
                  </span>
                  <button onClick={() => inspect(x.id)}>Ix {x.path} ↗</button>
                </div>
              ))}
              {l.after !== undefined && (
                <small>
                  {migration ? 'New' : 'Source'} vault at transaction end · {amt(l.after)}{' '}
                  {asset.symbol}
                </small>
              )}
              <button className="pool-inspect" onClick={() => inspect(e.id)}>
                Inspect transfer · instruction {e.path} <ArrowUpRight size={13} />
              </button>
            </section>
          );
        })}
        {!migration && (
          <p className="fine-print">
            No destination pool was verified by this withdrawal. Ownership and intent require
            separate evidence.
          </p>
        )}
        {window.group.length > 1 && (
          <details>
            <summary>{window.group.length} withdrawals in this window</summary>
            {window.group.map((g) => (
              <p key={g.action.id}>
                <a
                  href={'https://explorer.solana.com/tx/' + g.action.signature}
                  target="_blank"
                  rel="noreferrer"
                >
                  Slot {g.slot} · instruction {g.action.path} ↗
                </a>
              </p>
            ))}
          </details>
        )}
        <footer>
          <a
            href={'https://explorer.solana.com/tx/' + item.action.signature}
            target="_blank"
            rel="noreferrer"
          >
            On-chain transaction ↗
          </a>
          <a href={item.action.source} target="_blank" rel="noreferrer">
            Instruction decoder ↗
          </a>
        </footer>
      </article>
    </main>
  );
}

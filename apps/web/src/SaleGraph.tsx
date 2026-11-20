import { PayoutBranches } from './PayoutBranches';
import { IssuanceMap } from './IssuanceMap';
import { useState, useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { saleModels, saleOutflows, type SaleAlert } from '../../../packages/core/sale-alerts';
import { formatAmount, short, type Event, type Snapshot } from '../../../packages/core/types';

const txLink = (sig: string) => 'https://explorer.solana.com/tx/' + sig;
const account = (address: string) => (
  <a
    title={address}
    href={'https://explorer.solana.com/address/' + address}
    target="_blank"
    rel="noreferrer"
  >
    {short(address, 7)} ↗
  </a>
);
const amount = (e: Event, n = e.amount) =>
  formatAmount(n, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
const proof = (sig: string, label: string) => (
  <a href={txLink(sig)} target="_blank" rel="noreferrer">
    {label} ↗
  </a>
);
export function SaleGraph({
  s,
  items,
  back,
  inspect,
}: {
  s: Snapshot;
  items: SaleAlert[];
  back: () => void;
  inspect: (e: Event) => void;
}) {
  const [id, setId] = useState(
      () => new URLSearchParams(location.search).get('sale') ?? items[0].action.id,
    ),
    a = items.find((s) => s.action.id === id) ?? items[0];
  const outgoing = useMemo(() => saleOutflows(s, a), [s, a]);
  const [lotId, setLotId] = useState('');
  const lot =
    a.issuance.find((m) => m.event.id === lotId) ??
    a.issuance.reduce<SaleAlert['issuance'][number] | undefined>(
      (best, m) => (!best || BigInt(m.event.amount) > BigInt(best.event.amount) ? m : best),
      undefined,
    );
  const attributed = useMemo(() => (lot ? saleOutflows(s, a, lot.proceeds) : []), [s, a, lot]);
  const mainPayment = useMemo(
    () =>
      attributed
        .filter((p) => p.amounts.some((v) => BigInt(v) > 0n))
        .reduce<(typeof attributed)[number] | undefined>(
          (best, p) => (!best || BigInt(p.event.amount) > BigInt(best.event.amount) ? p : best),
          undefined,
        ),
    [attributed],
  );
  return (
    <main className="pool-workspace">
      <article className="pool-sheet">
        <header>
          <div>
            <small>
              {a.action.protocol} · slot {a.tx.slot}
            </small>
            <h2>{a.creator ? 'Large creator sale' : 'Additional issuance followed by sale'}</h2>
          </div>
          <button className="secondary" onClick={back}>
            Transfer graph
          </button>
        </header>
        <PayoutBranches s={s} sale={a} />
        {items.length > 1 && (
          <label>
            Sale
            <select value={a.action.id} onChange={(e) => setId(e.target.value)}>
              {items.map((x) => (
                <option key={x.action.id} value={x.action.id}>
                  {x.sold.asset.symbol} · {amount(x.sold)} · slot {x.tx.slot} · ix {x.action.path}
                </option>
              ))}
            </select>
          </label>
        )}
        {a.creator && (
          <p>
            Alerts start at 20% of the selling account balance. The recorded creator sold{' '}
            {formatAmount(
              String(
                (BigInt(a.sold.amount) * 10000n + BigInt(a.balance!) / 2n) / BigInt(a.balance!),
              ),
              2,
              2,
            )}
            % of its pre-sale balance. {proof(a.creator.signature, 'Creation evidence')}
          </p>
        )}
        {a.issuance.length > 1 && (
          <label>
            Issuance to trace
            <select value={lot?.event.id} onChange={(e) => setLotId(e.target.value)}>
              {a.issuance.map((m) => (
                <option value={m.event.id} key={m.event.id}>
                  {amount(m.event)} · slot {m.event.slot}
                </option>
              ))}
            </select>
          </label>
        )}
        {(lot ? [lot] : []).map((m) => (
          <section className="pool-leg" key={m.event.id}>
            <h3>Additional issuance · {amount(m.event)}</h3>
            <small>
              {proof(m.priorSignature, 'Earlier circulating balance')} ·{' '}
              {proof(m.event.signature, 'Issuance transaction')}
            </small>
            {m.hops.length > 0 && (
              <IssuanceMap key={m.event.id} lot={m} sale={a} payment={mainPayment} />
            )}
            <details className="mint-route">
              <summary>Chronological evidence · {m.hops.length} transfers</summary>
              <div>
                <small>Issue recipient</small>
                {account(m.event.targetOwner ?? m.event.target)}
              </div>
              {m.hops.map(({ event, amounts }) => (
                <div className="mint-hop" key={event.id}>
                  <small>
                    Slot {event.slot} · {proof(event.signature, 'Transfer evidence')}
                  </small>
                  <div>
                    {account(event.sourceOwner ?? event.source)} →{' '}
                    {account(event.targetOwner ?? event.target)} · <b>{amount(event)}</b>
                  </div>
                  <small>
                    From issuance ·{' '}
                    {saleModels
                      .map((model, i) => model + ' ' + amount(event, amounts[i]))
                      .join(' / ')}
                  </small>
                </div>
              ))}
            </details>
            <small>
              Issued tokens attributed to this sale ·{' '}
              {saleModels.map((v, i) => v + ' ' + amount(m.event, m.amounts[i])).join(' / ')}
              {m.uncertain ? ' · incomplete history' : ''}
            </small>
            <small>
              Sale proceeds attributable to issuance ·{' '}
              {saleModels
                .map((model, i) => model + ' ' + amount(a.received, m.proceeds[i]))
                .join(' / ')}
            </small>
          </section>
        ))}
        <div className="pool-route">
          <div>
            <small>Seller · {account(a.owner)}</small>
            <b>
              Sold {formatAmount(a.sold.amount, a.sold.asset.decimals, a.sold.asset.decimals)}{' '}
              {typeof a.creator?.args.symbol === 'string'
                ? a.creator.args.symbol
                : a.sold.asset.symbol}
            </b>
          </div>
          <ArrowRight />
          <div>
            <small>{a.action.protocol} · swap receipt</small>
            <b>Received {amount(a.received)}</b>
          </div>
        </div>
        <small>
          Token mint · {account(a.sold.asset.mint)} · {proof(a.tx.signature, 'Sale transaction')}
        </small>
        <p>
          Subsequent transfers from the seller in the loaded history. Each estimate shows how much
          of that payment could come from this sale, including after unwrapping WSOL.
        </p>
        {!outgoing.length && (
          <p>No subsequent payment in the received asset was observed in this evidence window.</p>
        )}
        {outgoing.map(({ event, amounts, uncertain }, index) => (
          <section className="pool-leg" key={event.id}>
            <div className="pool-values">
              <div>
                <small>Seller sent</small>
                <b>{amount(event)}</b>
              </div>
              <ArrowRight size={16} />
              <div>
                <small>Receiving account</small>
                {account(event.target)}
                {event.targetOwner && event.targetOwner !== event.target && (
                  <small>Owner · {account(event.targetOwner)}</small>
                )}
              </div>
            </div>
            <small>
              {saleModels.map((m, i) => m + ' ' + amount(event, amounts[i])).join(' / ')}
              {uncertain ? ' · incomplete history' : ''}
            </small>
            <small>
              {lot && (
                <span>
                  From selected issuance ·{' '}
                  {saleModels
                    .map((model, i) => model + ' ' + amount(event, attributed[index].amounts[i]))
                    .join(' / ')}
                  <br />
                </span>
              )}
              {proof(event.signature, 'Payment evidence')} ·{' '}
              <button className="pool-inspect" onClick={() => inspect(event)}>
                Inspect transfer ↗
              </button>
            </small>
          </section>
        ))}
      </article>
    </main>
  );
}

import { useMemo, useState } from 'react';
import { calculate } from '../../../packages/core/trace';
import { formatAmount, short, type Snapshot } from '../../../packages/core/types';
import { saleModels, type Sale } from '../../../packages/core/sale-alerts';

function proof(url: string, label: string, title?: string) {
  return (
    <a href={url} target="_blank" rel="noreferrer" title={title}>
      {label} ↗
    </a>
  );
}
export function PayoutBranches({ s, sale }: { s: Snapshot; sale: Sale }) {
  const [unit, setUnit] = useState<'USDC' | 'SOL'>('USDC');
  const rows = useMemo(() => {
    if (!s.chainflipPayouts?.length) return [];
    const models = saleModels.map((model) =>
      calculate({ ...s, model, rootEventId: sale.received.id, rootAmount: sale.received.amount }),
    );
    return s.chainflipPayouts
      .flatMap((p) => {
        const t = s.transactions.find((t) => t.signature === p.signature && !t.failed);
        const e = t?.events.find(
          (e) =>
            e.kind === 'transfer' &&
            e.asset.mint === 'SOL' &&
            e.target === p.deposit &&
            e.amount === p.input,
        );
        if (!e || BigInt(e.amount) <= 0n) return [];
        const allocations = models.map((m) => m.allocations[e.id]);
        const sol = allocations.map((a) => BigInt(a?.amount ?? 0));
        if (!sol.some((n) => n > 0n)) return [];
        return [
          {
            p,
            e,
            sol,
            usdc: sol.map((n) => (n * BigInt(p.output)) / BigInt(e.amount)),
            uncertain: allocations.some((a) => a?.status === 'uncertain'),
          },
        ];
      })
      .sort((a, b) => a.e.slot - b.e.slot || a.e.ordinal - b.e.ordinal);
  }, [s, sale]);
  if (!rows.length) return null;
  const fmt = (n: bigint) =>
    formatAmount(String(n), unit === 'SOL' ? 9 : 6, unit === 'SOL' ? 9 : 6);
  return (
    <section id="payouts" className="payouts">
      <header>
        <div>
          <small>Solana → Chainflip → Ethereum</small>
          <h3>Where the sale proceeds went</h3>
        </div>
        <label>
          Attribution{' '}
          <select value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}>
            <option>USDC</option>
            <option>SOL</option>
          </select>
        </label>
      </header>
      <p>
        {formatAmount(sale.sold.amount, sale.sold.asset.decimals)} {sale.sold.asset.symbol} sold for{' '}
        {formatAmount(sale.received.amount, sale.received.asset.decimals, 9)}{' '}
        {sale.received.asset.symbol}. Each branch attributes a share of the actual net payout using
        its share of the SOL sent.
      </p>
      {rows.map(({ p, e, sol, usdc, uncertain }) => (
        <div className="payout-branch" key={e.id}>
          <div className="payout-path">
            <div>
              <small>Sender · {short(e.source)}</small>
              <b>
                {proof(
                  'https://explorer.solana.com/tx/' + p.signature,
                  formatAmount(p.input, 9, 9) + ' SOL',
                  e.source,
                )}
              </b>
            </div>
            <span>→</span>
            <div>
              <small>Chainflip channel</small>
              {proof(
                'https://chainflip-swap.chainflip.io/v2/swaps/' + p.signature,
                short(p.deposit),
                p.deposit,
              )}
            </div>
            <span>→</span>
            <div>
              <small>
                Ethereum ·{' '}
                {proof(
                  'https://etherscan.io/address/' + p.destination,
                  short(p.destination),
                  p.destination,
                )}
              </small>
              <b>
                {proof('https://etherscan.io/tx/' + p.tx, formatAmount(p.output, 6, 6) + ' USDC')}
              </b>
            </div>
          </div>
          <div className="payout-models">
            {saleModels.map((m, i) => (
              <div key={m}>
                <small>{m === 'HAIRCUT' ? 'Haircut' : m}</small>
                {fmt((unit === 'SOL' ? sol : usdc)[i])} {unit}
              </div>
            ))}
          </div>
          <details>
            <summary>Solana vault transfer & evidence</summary>
            <p>
              {proof(
                'https://explorer.solana.com/tx/' + p.sweepSignature,
                formatAmount(p.swept, 9, 9) + ' SOL',
              )}{' '}
              · {short(p.deposit)} →{' '}
              {proof('https://explorer.solana.com/address/' + p.vault, short(p.vault), p.vault)}.
              The vault collected the channel balance including other incoming lamports.
            </p>
          </details>
          {uncertain && <small>Estimate includes incomplete account history.</small>}
        </div>
      ))}
      <strong>Total attributed · {unit}</strong>
      <div className="payout-models">
        {saleModels.map((m, i) => (
          <div key={m}>
            <small>{m === 'HAIRCUT' ? 'Haircut' : m}</small>
            {fmt(rows.reduce((n, r) => n + (unit === 'SOL' ? r.sol : r.usdc)[i], 0n))}
          </div>
        ))}
      </div>
    </section>
  );
}

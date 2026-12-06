import {
  formatAmount,
  short,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';

export function standaloneActivity(s: Snapshot) {
  const tx = s.transactions.length === 1 && !s.view.walletAddress ? s.transactions[0] : undefined;
  return tx && tx.events.every((e) => e.kind === 'fee') ? tx : undefined;
}

export function TransactionActivity({ tx }: { tx: NormalizedTransaction }) {
  const fee = tx.events.find((e) => e.path === 'fee');
  const payer = fee && tx.balances.find((b) => b.account === fee.source && b.asset.mint === 'SOL');
  const otherChanges = tx.balances.filter(
    (b) => BigInt(b.post) - BigInt(b.pre) + (b === payer ? BigInt(tx.fee) : 0n) !== 0n,
  );
  return (
    <section className="transaction-activity">
      <h2>{tx.failed ? 'Transaction failed' : 'No transfer decoded'}</h2>
      <p>
        {payer && !otherChanges.length
          ? 'The network fee is the only net change in recorded SOL and token balances.'
          : otherChanges.length
            ? 'Balances changed beyond the fee. The available instructions do not establish a transfer path.'
            : 'There is no decoded transfer path to draw.'}
      </p>
      <strong>{formatAmount(tx.fee, 9, 9)} SOL network fee</strong>
      {fee && (
        <p>
          Paid by{' '}
          <a href={'https://solscan.io/account/' + fee.source} target="_blank" rel="noreferrer">
            {short(fee.source, 7)} ↗
          </a>
        </p>
      )}
      {tx.programMessage && <p>Program log · {tx.programMessage}</p>}
      {!!tx.nonce?.length && <p>Nonce account activity is recorded in the transaction details.</p>}
      <a href={'https://solscan.io/tx/' + tx.signature} target="_blank" rel="noreferrer">
        Open in Solscan ↗
      </a>
    </section>
  );
}

import { useState } from 'react';
import type { NonceCheck, NonceOperation } from '../../../packages/core/nonce';
import {
  formatAmount,
  short,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';
import { api } from './api';
import './nonce.css';

const titles = {
  advance: 'Advance nonce',
  initialize: 'Initialize nonce',
  authorize: 'Change nonce authority',
  withdraw: 'Withdraw SOL from nonce account',
  upgrade: 'Upgrade nonce account',
};

export function nonceTitle(op: NonceOperation) {
  return op.kind === 'advance' && op.usage === 'candidate'
    ? 'Durable nonce check'
    : titles[op.kind];
}

export function standaloneNonce(s: Snapshot) {
  const tx = s.transactions.length === 1 && !s.view.walletAddress ? s.transactions[0] : undefined;
  return tx?.nonce?.length && !tx.events.some((e) => e.kind === 'transfer') ? tx : undefined;
}

function address(value: string) {
  return (
    <a href={'https://solscan.io/account/' + value} target="_blank" rel="noreferrer" title={value}>
      {short(value, 7)} ↗
    </a>
  );
}

function Verify({
  tx,
  op,
}: {
  tx: NormalizedTransaction;
  op: Extract<NonceOperation, { kind: 'advance' }>;
}) {
  const [proof, setProof] = useState<NonceCheck>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    setError('');
    try {
      const result = await api<NonceCheck>('/nonce/' + tx.signature);
      if (
        result.account !== op.account ||
        result.blockhash !== op.blockhash ||
        result.slot !== tx.slot ||
        result.failed !== tx.failed
      )
        throw new Error('The finalized transaction differs from the open record.');
      setProof(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {proof?.result === 'derived' ? (
        <>
          <strong>Derived nonce matches</strong>
          <p>
            The signed hash matches the value derived from the parent block of the preceding nonce
            transaction. This supports durable use. Historical account data was not read.
          </p>
          <p>
            <a
              href={'https://solscan.io/tx/' + proof.previousSignature}
              target="_blank"
              rel="noreferrer"
            >
              Previous transaction · slot {proof.previousSlot} ↗
            </a>
            {proof.previousFailed && ' · failed'}
          </p>
          <p>
            <a
              href={'https://explorer.solana.com/block/' + proof.parentSlot}
              target="_blank"
              rel="noreferrer"
            >
              Parent block · slot {proof.parentSlot} ↗
            </a>
          </p>
          <details>
            <summary>Hash comparison</summary>
            <p>SHA-256 of the UTF-8 prefix DURABLE_NONCE followed by the parent blockhash bytes.</p>
            <small>Parent blockhash</small>
            <code>{proof.parentHash}</code>
            <small>Derived value and signed hash</small>
            <code>{proof.blockhash}</code>
          </details>
        </>
      ) : proof?.result === 'recent' ? (
        <>
          <strong>Recent blockhash confirmed</strong>
          <p>
            The signed hash matches{' '}
            <a
              href={'https://explorer.solana.com/block/' + proof.parentSlot}
              target="_blank"
              rel="noreferrer"
            >
              parent block {proof.parentSlot} ↗
            </a>
            . This was an ordinary advance.
          </p>
        </>
      ) : (
        <>
          <p>
            Instruction 0 advances a nonce. A regular transaction can start the same way. Durable
            use remains unverified.
          </p>
          {proof?.result === 'unknown' && <p role="status">{proof.reason}</p>}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className="secondary full"
            disabled={busy || !op.blockhash}
            onClick={check}
          >
            {busy
              ? 'Checking finalized history…'
              : op.blockhash
                ? 'Check nonce history'
                : 'Signed blockhash unavailable'}
          </button>
        </>
      )}
      {tx.failed && (
        <p>
          {proof?.result === 'recent'
            ? 'The advance was rolled back.'
            : 'A failed durable transaction can still consume the nonce.'}
        </p>
      )}
    </>
  );
}

export function NoncePanel({
  tx,
  selectedPath,
  expanded = false,
}: {
  tx: NormalizedTransaction;
  selectedPath?: string;
  expanded?: boolean;
}) {
  if (!tx.nonce?.length) return null;
  const selected = tx.nonce.find((op) => op.path === selectedPath);
  const operations = expanded ? tx.nonce : [selected ?? tx.nonce[0]];
  return (
    <section className="nonce-panel" aria-label="Nonce instructions">
      {operations.map((op, index) => (
        <details key={op.path} open={index === 0 && (expanded || !!selected)}>
          <summary>
            {nonceTitle(op)}
            {operations.length > 1 ? ` · ${op.path}` : ''}
          </summary>
          <small>
            System Program · instruction {op.path} ·{' '}
            {op.status === 'applied'
              ? 'Succeeded'
              : op.status === 'failed-transaction'
                ? 'Transaction failed'
                : 'Status unknown'}
          </small>
          <p>Nonce account {address(op.account)}</p>
          {'authority' in op && (
            <p>
              {op.kind === 'initialize' ? 'Designated authority' : 'Instruction authority'}{' '}
              {address(op.authority)}
            </p>
          )}
          {op.kind === 'authorize' && <p>Proposed authority {address(op.newAuthority)}</p>}
          {op.kind === 'withdraw' && (
            <p>
              {op.status === 'applied' ? 'Withdrawal' : 'Requested'} ·{' '}
              {formatAmount(op.lamports, 9, 9)} SOL → {address(op.destination)}
              {op.status === 'failed-transaction' && ' · No funds moved.'}
              {op.status === 'applied' && op.account === op.destination && ' · Same account.'}
            </p>
          )}
          {op.kind === 'advance' &&
            (op.usage === 'candidate' ? (
              <Verify tx={tx} op={op} />
            ) : (
              <p>This instruction cannot establish durable use for the transaction.</p>
            ))}
          {!expanded && tx.nonce!.length > 1 && (
            <p>See all {tx.nonce!.length} nonce instructions in Sources &amp; raw.</p>
          )}
          <a
            href="https://solana.com/docs/core/transactions/durable-nonces"
            target="_blank"
            rel="noreferrer"
          >
            How Solana nonces work ↗
          </a>
        </details>
      ))}
    </section>
  );
}

import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { nonceOperations, type NonceCheck } from '../../packages/core/nonce.js';

type Rpc = (method: string, params: unknown[]) => Promise<any>;
const parsed = {
  commitment: 'finalized',
  encoding: 'jsonParsed',
  maxSupportedTransactionVersion: 1,
};
const header = { commitment: 'finalized', transactionDetails: 'none', rewards: false };

function operations(raw: any) {
  const message = raw.transaction.message;
  const keys = message.accountKeys.map((a: any) => a.pubkey);
  const rows = message.instructions.flatMap((ix: any, i: number) => [
    { ix, path: String(i) },
    ...(raw.meta.innerInstructions?.find((g: any) => g.index === i)?.instructions ?? []).map(
      (child: any, j: number) => ({ ix: child, path: i + '.' + j }),
    ),
  ]);
  return nonceOperations(raw, keys, rows);
}

// An explicit historical check. Never use current account state or today's
// isBlockhashValid response to classify a past transaction.
export async function checkNonce(signature: string, rpc: Rpc): Promise<NonceCheck | undefined> {
  const tx = await rpc('getTransaction', [signature, parsed]);
  if (!tx?.meta || tx.transaction.signatures[0] !== signature) return;
  const op = operations(tx)[0];
  if (op?.kind !== 'advance' || op.usage !== 'candidate' || !op.blockhash) return;
  const { account, blockhash } = op;
  const base = { account, blockhash, slot: tx.slot, failed: !!tx.meta.err };
  const unknown = (reason: string): NonceCheck => ({ ...base, result: 'unknown', reason });
  const current = await rpc('getBlock', [tx.slot, header]);
  if (current?.previousBlockhash === blockhash)
    return { ...base, result: 'recent', parentSlot: current.parentSlot };

  const [last] = await rpc('getSignaturesForAddress', [
    account,
    { before: signature, limit: 1, commitment: 'finalized' },
  ]);
  if (!last || !(last.slot < tx.slot))
    return unknown(
      'No preceding account transaction in a distinct earlier slot could be established.',
    );
  const previous = await rpc('getTransaction', [last.signature, parsed]);
  if (
    !previous?.meta ||
    previous.transaction.signatures[0] !== last.signature ||
    previous.slot !== last.slot ||
    !!previous.meta.err !== !!last.err
  )
    return unknown('The preceding account transaction could not be verified.');
  const changes = operations(previous).filter((o) => o.account === account);
  const prior = changes[0];
  if (
    changes.length !== 1 ||
    (prior.kind !== 'advance' && prior.kind !== 'initialize') ||
    (previous.meta.err && !(prior.kind === 'advance' && prior.usage === 'candidate'))
  )
    return unknown(
      'The preceding account transaction does not identify a single possible nonce update.',
    );

  // Solana derives a new durable nonce from the last blockhash available
  // when the instruction ran, i.e. the parent hash, even across skipped slots.
  // https://docs.rs/solana-nonce/latest/src/solana_nonce/state.rs.html
  const block = await rpc('getBlock', [last.slot, header]);
  if (!block?.previousBlockhash || !(block.parentSlot < last.slot))
    return unknown('The preceding transaction’s parent block is unavailable.');
  const hash = bs58.decode(block.previousBlockhash);
  if (hash.length !== 32) return unknown('The parent blockhash is invalid.');
  const derived = createHash('sha256').update('DURABLE_NONCE').update(hash).digest();
  if (bs58.encode(derived) !== blockhash)
    return unknown(
      'The derived nonce did not match. The full recent blockhash queue was not checked.',
    );
  return {
    ...base,
    result: 'derived',
    previousSignature: last.signature,
    previousSlot: last.slot,
    previousFailed: !!previous.meta.err,
    parentSlot: block.parentSlot,
    parentHash: block.previousBlockhash,
  };
}

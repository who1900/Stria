import { SOL, WSOL, type NormalizedTransaction } from './types.js';

// Replay both ledgers in one pass. Wrapping changes token supply within
// the account. Unwrapping debits tokens and moves their backing lamports.
export function balanceWarnings(tx: Pick<NormalizedTransaction, 'balances' | 'events'>) {
  const net = new Map<string, bigint>();
  const change = (account: string, mint: string, n: bigint) => {
    const k = account + '/' + mint;
    net.set(k, (net.get(k) ?? 0n) + n);
  };
  for (const e of tx.events) {
    const n = BigInt(e.amount),
      mint = e.asset.mint;
    if (e.kind !== 'wrap') change(e.source, mint, -n);
    if (e.kind !== 'unwrap') change(e.target, mint, n);
    if (mint === WSOL && e.kind !== 'wrap') {
      change(e.source, SOL.mint, -n);
      change(e.target, SOL.mint, n);
    }
  }
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const b of tx.balances) {
    const k = b.account + '/' + b.asset.mint;
    if (seen.has(k)) warnings.push('Duplicate balance snapshot on ' + k);
    seen.add(k);
    const residual =
      BigInt(b.post) - BigInt(b.pre) - (net.get(b.account + '/' + b.asset.mint) ?? 0n);
    if (residual)
      warnings.push('Unexplained ' + b.asset.symbol + ' delta ' + residual + ' on ' + b.account);
  }
  // Synthetic endpoints have no on-chain balance. Temporary token
  // accounts may be absent on both sides only when their net change is zero.
  for (const [k, n] of net)
    if (n && !seen.has(k) && /^[1-9A-HJ-NP-Za-km-z]{32,44}\//.test(k))
      warnings.push('Missing balance snapshot on ' + k);
  return warnings;
}

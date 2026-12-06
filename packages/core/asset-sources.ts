import { WSOL, type Event, type NormalizedTransaction } from './types.js';

/** A preview is deliberately outside the investigation journal until the user adds it. */
export interface SourcePage {
  credits: Event[];
  scanned: number;
  unordered: number;
  cursor?: string;
  provider: 'helius' | 'rpc';
}

export const debitMint = (e: Event) => (e.kind === 'wrap' ? 'SOL' : e.asset.mint);
export const creditMint = (e: Event) => (e.kind === 'unwrap' ? 'SOL' : e.asset.mint);

export function openingBalance(tx: NormalizedTransaction, e: Event) {
  const amount = (mint: string) =>
    tx.balances.find((b) => b.account === e.source && b.asset.mint === mint)?.pre;
  const mint = debitMint(e);
  const pre = amount(mint);
  if (pre == null) return null;
  // The native account balance also backs WSOL. Do not count that principal twice.
  const balance = BigInt(pre) - (mint === 'SOL' ? BigInt(amount(WSOL) ?? '0') : 0n);
  return balance < 0n ? null : balance.toString();
}

export function newestCredits(a: Event, b: Event) {
  return (
    b.slot - a.slot ||
    (b.transactionIndex ?? -1) - (a.transactionIndex ?? -1) ||
    a.signature.localeCompare(b.signature) ||
    b.ordinal - a.ordinal
  );
}

// Never substitute the owner for the debited token account. A receipt to a
// sibling ATA, including one with the same symbol, cannot fund this debit.
export function priorCredits(anchor: Event, transactions: NormalizedTransaction[]) {
  const credits: Event[] = [];
  let unordered = 0;
  for (const tx of transactions) {
    if (tx.failed || tx.slot > anchor.slot) continue;
    for (const e of tx.events) {
      if (
        e.target !== anchor.source ||
        creditMint(e) !== debitMint(anchor) ||
        (e.source === e.target && e.kind !== 'wrap' && e.kind !== 'unwrap') ||
        e.kind === 'adjustment' ||
        e.kind === 'fee' ||
        BigInt(e.amount) <= 0n
      )
        continue;
      if (e.signature === anchor.signature) {
        if (e.ordinal >= anchor.ordinal) continue;
      } else if (e.slot === anchor.slot) {
        if (e.transactionIndex == null || anchor.transactionIndex == null) {
          unordered++;
          continue;
        }
        if (e.transactionIndex >= anchor.transactionIndex) continue;
      }
      credits.push(e);
    }
  }
  return { credits: credits.sort(newestCredits), unordered };
}

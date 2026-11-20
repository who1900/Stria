import { calculate } from './trace.js';
import { ordered, type Coverage, type Event, type Model, type Snapshot } from './types.js';

type Amounts = Record<Model, string>;
const models = ['LIFO', 'FIFO', 'HAIRCUT'] as const;
export interface EvidenceStep {
  signature: string;
  slot: number;
  movements: Event[];
  balanceGap: boolean;
  totals: Amounts;
  delta: Amounts;
}
export interface StepPage {
  steps: EvidenceStep[];
  baseline: Amounts;
  next: number | null;
}

// Keep the payment and its recorded opening balances in every replay. The varying
// input is the chronological prefix of newly discovered evidence.
export function replayEvidence(s: Snapshot, c: Coverage, offset: number): StepPage {
  const report = c.comparison!;
  const target = s.transactions.flatMap((t) => t.events).find((e) => e.id === c.checkedForEvent);
  if (
    !target ||
    report.rootEventId !== s.rootEventId ||
    report.rootAmount !== s.rootAmount ||
    report.lastRevision !== s.revision
  )
    throw new Error('History comparison does not match this revision.');
  const ids = new Set(report.added);
  const added = ordered(s.transactions.filter((t) => ids.has(t.signature)));
  if (added.length !== ids.size) throw new Error('Recorded evidence is missing.');
  const relevant = added.filter(
    (t) =>
      t.slot < target.slot ||
      (t.slot === target.slot &&
        (t.index === null ||
          target.transactionIndex === null ||
          t.index <= target.transactionIndex)),
  );
  if (offset > relevant.length) throw new Error('Invalid evidence offset.');
  const transactions = s.transactions.filter((t) => !ids.has(t.signature));
  const replay = () => {
    let balanceGap = false;
    const values = {} as Amounts;
    for (const model of models) {
      const result = calculate({ ...s, transactions, model }, target.id);
      const a = result.allocations[target.id];
      balanceGap ||= result.warnings.some((w) => w.startsWith('History gap before '));
      if (!a) throw new Error('Payment cannot be reconstructed from this evidence.');
      values[model] = a.amount;
    }
    return { values, balanceGap };
  };
  const baseline = replay().values;
  transactions.push(...relevant.slice(0, offset));
  let previous = offset ? replay().values : baseline;
  const steps: EvidenceStep[] = [];
  for (const tx of relevant.slice(offset, offset + 5)) {
    transactions.push(tx);
    const { values: totals, balanceGap } = replay(),
      delta = {} as Amounts;
    for (const m of models) delta[m] = (BigInt(totals[m]) - BigInt(previous[m])).toString();
    steps.push({
      signature: tx.signature,
      slot: tx.slot,
      movements: tx.events.filter((e) =>
        [e.source, e.target, e.sourceOwner, e.targetOwner].includes(c.address),
      ),
      balanceGap,
      totals,
      delta,
    });
    previous = totals;
  }
  const end = offset + steps.length;
  if (end === relevant.length && models.some((m) => previous[m] !== report.after[m]))
    throw new Error(
      'Replay differs from the saved result. Check the evidence and calculation version.',
    );
  return { baseline, steps, next: end < relevant.length ? end : null };
}

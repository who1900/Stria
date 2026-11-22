import { calculateEstimates, type PathEstimate } from '../../../packages/core/path-attribution';
import type { NormalizedTransaction, Snapshot } from '../../../packages/core/types';

export type PathRequest =
  | { type: 'evidence'; transactions: NormalizedTransaction[] }
  | { type: 'settings'; coverage: Snapshot['coverage']; days: number }
  | { type: 'calculate'; request: number; signatures: string[]; ids: string[]; rootAmount: string };
export type PathResponse =
  { request: number; rows: PathEstimate[] } | { request: number; error: string };

const evidence = new Map<string, NormalizedTransaction>();
let settings: Pick<Snapshot, 'coverage' | 'days'>;
self.onmessage = ({ data }: MessageEvent<PathRequest>) => {
  if (data.type === 'settings') {
    settings = data;
    return;
  }
  if (data.type === 'evidence') {
    for (const tx of data.transactions) evidence.set(tx.signature, tx);
    return;
  }
  const { request, ids, signatures, rootAmount } = data;
  try {
    const transactions = signatures.map((sig) => {
      const tx = evidence.get(sig);
      if (!tx) throw Error('Missing evidence for the path estimate');
      return tx;
    });
    const rows = calculateEstimates(
      { ...settings, transactions },
      ids[0],
      rootAmount,
      ids[ids.length - 1],
      new Set(ids),
    );
    self.postMessage({ request, rows } satisfies PathResponse);
  } catch (e) {
    self.postMessage({
      request,
      error: e instanceof Error ? e.message : String(e),
    } satisfies PathResponse);
  }
};

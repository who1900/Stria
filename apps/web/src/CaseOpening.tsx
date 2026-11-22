import { ArrowRight, ChevronLeft, ChevronRight, Wallet } from 'lucide-react';
import { useState } from 'react';
import type { CaseOpening } from '../../../packages/core/case-opening';
import { formatAmount, short, type Snapshot } from '../../../packages/core/types';
import './case-opening.css';

export type OpeningState = {
  id: string;
  preview?: CaseOpening;
  loaded: number;
  error?: string;
};

export async function readJournal(
  preview: CaseOpening,
  transactions: Snapshot['transactions'],
  signal: AbortSignal,
  progress?: (count: number) => void,
  shareToken?: string | null,
): Promise<Snapshot> {
  const offset = transactions.length;
  const response = await fetch(
    (shareToken
      ? '/api/public/' + encodeURIComponent(shareToken)
      : '/api/traces/' + encodeURIComponent(preview.id)) +
      '/journal?revision=' +
      preview.revision +
      '&offset=' +
      offset,
    { signal },
  );
  if (!response.ok || !response.body) {
    const problem = await response.json().catch(() => null);
    throw Object.assign(
      new Error(
        problem?.error ||
          'The evidence journal could not be loaded (HTTP ' + response.status + ').',
      ),
      { status: response.status },
    );
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const partial: string[] = [];
  let metadata: Omit<Snapshot, 'transactions'> | undefined,
    complete = false;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      const records = result.value.split('\n');
      const tail = records.pop()!;
      for (const line of records) {
        partial.push(line);
        const record = JSON.parse(partial.join(''));
        partial.length = 0;
        if (!metadata) {
          metadata = record.metadata;
          if (
            metadata?.id !== preview.id ||
            metadata.revision !== preview.revision ||
            record.total !== preview.total ||
            record.offset !== offset
          )
            throw new Error('The journal does not match the requested revision.');
        } else if (
          !complete &&
          Array.isArray(record.transactions) &&
          record.transactions.length &&
          record.offset === transactions.length &&
          transactions.length + record.transactions.length <= preview.total
        ) {
          transactions.push(...record.transactions);
          progress?.(transactions.length);
        } else if (
          !complete &&
          record.complete === true &&
          record.total === preview.total &&
          transactions.length === preview.total
        ) {
          complete = true;
        } else {
          throw new Error('Unexpected journal page. Retry the evidence download.');
        }
      }
      if (tail) partial.push(tail);
    }
    if (!metadata || !complete || partial.length) throw new Error('Evidence download interrupted.');
    return { ...metadata, transactions };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function OpeningCase({
  state,
  retry,
  back,
}: {
  state: OpeningState;
  retry: () => void;
  back?: () => void;
}) {
  const { preview, loaded, error } = state;
  const [index, setIndex] = useState<number | undefined>();
  const current = Math.min(
    index ?? (preview?.movements.length ?? 1) - 1,
    (preview?.movements.length ?? 1) - 1,
  );
  const movement = preview?.movements[current];
  return (
    <main className="opening-case">
      {back && (
        <button className="link" onClick={back}>
          Return to open map
        </button>
      )}
      <h1>{preview?.title || 'Opening investigation…'}</h1>
      {movement && preview && (
        <section className="opening-path" aria-label="Observed movement preview">
          <div className="opening-path-nav">
            <strong>{preview.scope}</strong>
            {preview.movements.length > 1 && (
              <>
                <button
                  type="button"
                  className="icon"
                  aria-label="Previous preview movement"
                  disabled={current === 0}
                  onClick={() => setIndex(current - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span>
                  {current + 1} / {preview.movements.length}
                </span>
                <button
                  type="button"
                  className="icon"
                  aria-label="Next preview movement"
                  disabled={current === preview.movements.length - 1}
                  onClick={() => setIndex(current + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </>
            )}
          </div>
          {preview.scopeCount > preview.movements.length && (
            <p className="opening-sample">
              Previewing {preview.movements.length} of {preview.scopeCount.toLocaleString()} saved
              movements
            </p>
          )}
          <div className="opening-movement">
            <div className="opening-wallet" title={movement.source}>
              <Wallet size={20} />
              <b>{movement.sourceLabel || short(movement.source)}</b>
              {movement.sourceLabel && <small>{short(movement.source)}</small>}
            </div>
            <div className="opening-edge">
              <b>
                {formatAmount(movement.amount, movement.decimals, movement.decimals)}{' '}
                {movement.symbol}
              </b>
              <span>
                <ArrowRight size={15} />
              </span>
            </div>
            <div className="opening-wallet" title={movement.target}>
              <Wallet size={20} />
              <b>{movement.targetLabel || short(movement.target)}</b>
              {movement.targetLabel && <small>{short(movement.target)}</small>}
            </div>
          </div>
          <a target="_blank" rel="noreferrer" href={'https://solscan.io/tx/' + movement.signature}>
            View transaction ↗
          </a>
        </section>
      )}
      {preview && (
        <p className="opening-sample">
          {preview.coverage.complete || preview.coverage.partial
            ? `Saved history windows · ${preview.coverage.complete} complete · ${preview.coverage.partial} partial`
            : 'No history windows verified in this investigation.'}
        </p>
      )}
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <button className="primary" onClick={retry}>
            Retry loading
          </button>
        </div>
      ) : (
        <div role="status">
          {preview ? (
            <>
              Loading evidence · {loaded.toLocaleString()} of {preview.total.toLocaleString()}{' '}
              transactions
              <progress
                aria-label="Evidence downloaded"
                value={loaded}
                max={Math.max(1, preview.total)}
              />
            </>
          ) : (
            'Retrieving saved map…'
          )}
        </div>
      )}
    </main>
  );
}

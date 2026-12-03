import type { CaseOpening } from '../../../packages/core/case-opening';
import type { Snapshot } from '../../../packages/core/types';
import { journalCodec, unpackJournalPage } from '../../../packages/core/journal';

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
      offset +
      '&codec=' +
      journalCodec,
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
  let yieldAt = performance.now() + 24;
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
          const page = record.codec === undefined ? record.transactions : unpackJournalPage(record);
          transactions.push(...page);
          progress?.(transactions.length);
          // A buffered stream can resolve many reads in the same microtask queue. Give
          // input and paint a turn between complete pages, including on cache-fast links.
          if (performance.now() >= yieldAt) {
            await new Promise<void>((resume) => setTimeout(resume, 0));
            signal.throwIfAborted();
            yieldAt = performance.now() + 24;
          }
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

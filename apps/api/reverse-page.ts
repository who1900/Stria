import { z } from 'zod';
import { WSOL, parseAmount, type Event, type Snapshot } from '../../packages/core/types.js';
import { debitMint } from '../../packages/core/asset-sources.js';
import type { ReverseRun } from '../../packages/core/reverse-trace.js';
import type { Provider } from './provider.js';

const incoming = z.object({
  data: z.array(
    z.object({
      signature: z.string(),
      slot: z.number(),
      transactionIdx: z.number(),
      amount: z.string().regex(/^\d+$/),
      mint: z.string(),
      fromUserAccount: z.string().nullish(),
      fromTokenAccount: z.string().nullish(),
      toTokenAccount: z.string().nullish(),
    }),
  ),
  paginationToken: z.string().nullish(),
});

// The owner index is a discovery tool only. Exact account, mint, execution
// order and actual credited amounts are checked again on decoded transactions.
export async function reversePage(
  provider: Provider,
  indexed: boolean,
  s: Snapshot,
  run: ReverseRun,
  e: Event,
) {
  const cursor = run.pending[0].cursor;
  const known = new Map(s.transactions.map((t) => [t.signature, t]));
  const mint = debitMint(e);
  if (
    indexed &&
    mint !== 'SOL' &&
    mint !== WSOL &&
    e.sourceOwner &&
    (!cursor || cursor.startsWith('in:'))
  ) {
    let raw;
    try {
      raw = await provider.rpc('getTransfersByAddress', [
        e.sourceOwner,
        {
          direction: 'in',
          mint,
          solMode: 'separate',
          sortOrder: 'desc',
          commitment: 'finalized',
          limit: 100,
          filters: { slot: { lte: e.slot } },
          paginationToken: cursor?.slice(3),
        },
      ]);
    } catch (error) {
      if (
        cursor ||
        !/not available|not supported|not found|not enabled|unauthorized|upgrade|plan|403/i.test(
          String(error),
        )
      )
        throw error;
    }
    if (raw !== undefined) {
      const { data, paginationToken } = incoming.parse(raw);
      const root = s.transactions.flatMap((t) => t.events).find((x) => x.id === run.start);
      const min =
        root?.asset.id === e.asset.id
          ? BigInt(parseAmount(run.minimum ?? '0', e.asset.decimals))
          : 0n;
      const rows = data.filter(
        (r) =>
          r.toTokenAccount === e.source &&
          r.mint === mint &&
          BigInt(r.amount) >= min &&
          (r.slot < e.slot ||
            r.signature === e.signature ||
            (r.slot === e.slot &&
              e.transactionIndex != null &&
              r.transactionIdx < e.transactionIndex)) &&
          !s.view.hiddenTransactions?.includes(r.signature) &&
          ![r.fromUserAccount, r.fromTokenAccount].some((a) => a && s.view.hidden.includes(a)),
      );
      if (run.order === 'largest')
        rows.sort((a, b) =>
          a.amount === b.amount ? 0 : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1,
        );
      const senders = new Set<string>(),
        signatures = new Set<string>();
      for (const r of rows) {
        const sender = r.fromUserAccount ?? r.fromTokenAccount ?? r.signature;
        if (senders.has(sender)) continue;
        senders.add(sender);
        signatures.add(r.signature);
        if (senders.size >= run.width) break;
      }
      const transactions = [];
      for (const sig of signatures)
        transactions.push(known.get(sig) ?? (await provider.transaction(sig, true)));
      return {
        transactions,
        scanned: data.length,
        cursor: paginationToken ? 'in:' + paginationToken : undefined,
        indexed: true,
      };
    }
  }
  if (cursor?.startsWith('in:'))
    throw Error('The incoming transfer index is required to resume this page.');
  const page = await provider.history(
    e.source,
    0,
    e.slot,
    cursor ?? (indexed ? undefined : e.signature),
    undefined,
    indexed ? 100 : 12,
    'desc',
    undefined,
    known,
    true,
  );
  return {
    transactions: page.transactions,
    scanned: page.transactions.length,
    cursor: page.coverage.cursor,
    indexed: false,
  };
}

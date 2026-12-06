import type { Snapshot, NormalizedTransaction } from '../../packages/core/types.js';

type Funding = NonNullable<Snapshot['funding']>[number];

export async function earliestFunding(
  address: string,
  previous: Funding | undefined,
  load: (cursor?: string) => Promise<{ data: unknown[]; paginationToken?: string | null }>,
  decode: (raw: unknown) => NormalizedTransaction,
): Promise<Funding> {
  if (previous?.address !== address) previous = undefined;
  if (previous?.complete && previous.event) return previous;
  // Older snapshots lack a cursor. Count that initial interval just once on rescan.
  let cursor = previous?.cursor;
  let scanned = cursor ? previous!.scanned : 0;
  let event: Funding['event'] = null;
  const seen = new Set<string>();
  for (let page = 0; page < 3; page++) {
    if (cursor) seen.add(cursor);
    const r = await load(cursor);
    if (
      !Array.isArray(r?.data) ||
      (r.paginationToken != null &&
        (typeof r.paginationToken !== 'string' ||
          !r.paginationToken ||
          seen.has(r.paginationToken)))
    )
      throw new Error('Invalid SOL funding history page or cursor');
    for (const raw of r.data) {
      const tx = decode(raw);
      scanned++;
      if (tx.failed) continue;
      event =
        tx.events.find(
          (e) =>
            e.asset.mint === 'SOL' &&
            e.target === address &&
            e.source !== address &&
            BigInt(e.amount) > 0n &&
            ['transfer', 'rent'].includes(e.kind),
        ) ?? null;
      if (event) break;
    }
    cursor = event ? undefined : (r.paginationToken ?? undefined);
    if (!cursor) break;
  }
  return {
    address,
    event,
    scanned,
    cursor,
    complete: !cursor,
    source: 'Helius oldest-first native account history. Earliest supported decoded SOL funding.',
  };
}

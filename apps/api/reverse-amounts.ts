import { z } from 'zod';
import { branches, inventory, type Ledger } from '../../packages/core/reverse-amounts.js';
import type { Snapshot } from '../../packages/core/types.js';
import type { Provider } from './provider.js';
const page = z.object({
  paginationToken: z.string().nullish(),
  data: z.array(
    z.object({
      signature: z.string(),
      slot: z.number().int(),
      transactionIdx: z.number().int(),
      instructionIdx: z.number().int(),
      innerInstructionIdx: z.number().int().nullish(),
      type: z.string(),
      mint: z.string(),
      amount: z.string().regex(/^\d{1,30}$/),
      fromTokenAccount: z.string().nullish(),
      toTokenAccount: z.string().nullish(),
    }),
  ),
});
export async function extendLedgers(s: Snapshot, provider: Pick<Provider, 'rpc'>, budget = 8) {
  const links = branches(s),
    { events, balance } = inventory(s);
  const list = (s.view.reverseLedgers ??= []);
  for (const id of links.keys())
    if (!list.some((l) => l.id === id))
      list.push({ id, changes: [], hits: [], pages: 0, done: false });
  for (let i = 0; i < budget; i++) {
    const l = list
      .filter((l) => !l.done && !l.error && links.has(l.id))
      .sort((a, b) => a.pages - b.pages)[0];
    if (!l) break;
    const p = events.get(l.id),
      ids = links.get(l.id)!;
    const credits = [...ids].map((id) => events.get(id)).filter((e) => !!e);
    const fail = (reason: string) => {
      l.error = reason;
    };
    if (
      !p ||
      credits.length !== ids.size ||
      !p.sourceOwner ||
      p.asset.mint === 'SOL' ||
      credits.some((e) => e.target !== p.source || e.asset.id !== p.asset.id)
    ) {
      fail('Requires one exact SPL token account and mint on both sides.');
      continue;
    }
    const b = balance(p, p.source);
    if (!b || BigInt(b.pre) - BigInt(b.post) !== BigInt(p.amount)) {
      fail('Payment balance is missing or includes other movements.');
      continue;
    }
    if (l.changes.length >= 49900) {
      fail('Account history limit reached.');
      continue;
    }
    const r = page.parse(
      await provider.rpc('getTransfersByAddress', [
        p.sourceOwner,
        {
          mint: p.asset.mint,
          solMode: 'separate',
          sortOrder: 'desc',
          commitment: 'finalized',
          limit: 100,
          filters: { slot: { gte: Math.min(...credits.map((e) => e.slot)), lte: p.slot } },
          paginationToken: l.cursor,
        },
      ]),
    );
    let opening = BigInt(b.pre) - l.changes.slice(1).reduce((a, x) => a + BigInt(x), 0n);
    for (const x of r.data) {
      const from = x.fromTokenAccount === p.source,
        to = x.toTokenAccount === p.source;
      if (!from && !to) continue;
      const key: NonNullable<Ledger['last']> = [
        x.slot,
        x.transactionIdx,
        x.instructionIdx,
        x.innerInstructionIdx ?? 0,
      ];
      const diff = l.last && key.map((v, i) => v - l.last![i]).find((n) => n !== 0);
      if (l.last && (diff ?? 0) >= 0) {
        fail('Ambiguous order in indexed history.');
        break;
      }
      l.last = key;
      const matches: typeof credits = [p, ...credits].filter((e) => e.signature === x.signature);
      if (matches.length && (matches.length !== 1 || l.lastSig === x.signature)) {
        fail('Multiple endpoint movements in one transaction.');
        break;
      }
      l.lastSig = x.signature;
      if (!l.hits.length && x.signature !== p.signature) continue;
      if (x.mint !== p.asset.mint || x.type !== 'transfer' || from === to) {
        fail('Unsupported movement in this interval.');
        break;
      }
      const delta = BigInt(x.amount) * (from ? -1n : 1n);
      if (matches.length) {
        const e = matches[0],
          end = balance(e, p.source);
        if (
          !end ||
          x.slot !== e.slot ||
          e.source !== x.fromTokenAccount ||
          e.target !== x.toTokenAccount ||
          x.amount !== e.amount ||
          BigInt(end.post) - BigInt(end.pre) !== delta ||
          (e !== p && BigInt(end.post) !== opening)
        ) {
          fail('Indexed movements do not reconcile with endpoint balances.');
          break;
        }
        l.hits.push({ id: e.id, index: l.changes.length });
      }
      if (l.changes.length) opening -= delta;
      if (opening < 0n) {
        fail('Negative reconstructed balance.');
        break;
      }
      l.changes.push(String(delta));
    }
    l.pages++;
    l.cursor = r.paginationToken ?? undefined;
    l.done = !l.cursor;
    if (l.done && l.hits.length !== credits.length + 1)
      fail('Missing endpoint in the transfer index.');
  }
  return list;
}

import { appendAccount, throughAccount } from '../../packages/core/account-replay.js';
import { conversion } from '../../packages/core/reverse-trace.js';
import { debitMint } from '../../packages/core/asset-sources.js';
import { WSOL, type Event } from '../../packages/core/types.js';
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
// Matching addresses and amounts alone cannot establish continuity across
// transactions. Check the closed account itself before restoring a tagged lot.
async function checkReturns(
  l: Ledger,
  p: Event,
  provider: Partial<Pick<Provider, 'history'>>,
  indexed: boolean,
) {
  if (!provider.history || !l.account || debitMint(p) !== 'SOL') return;
  const funded = new Map<string, (typeof l.account.details)[number]>();
  let budget = 3;
  for (const op of [...l.account.details].reverse()) {
    if (op.kind === 'rent' && BigInt(l.changes[op.at]) < 0n) funded.set(op.account, op);
    if (op.kind !== 'close' || BigInt(l.changes[op.at]) <= 0n) continue;
    const prior = funded.get(op.account);
    funded.delete(op.account);
    if (
      !prior ||
      prior.signature === op.signature ||
      prior.slot == null ||
      op.slot == null ||
      budget-- <= 0
    )
      continue;
    const page = await provider.history(
      op.account,
      prior.slot,
      op.slot,
      undefined,
      undefined,
      indexed ? 50 : 8,
      'desc',
      undefined,
      undefined,
      true,
    );
    if (page.coverage.status !== 'complete' || page.coverage.cursor) continue;
    const movements = page.transactions.flatMap((t) => t.events);
    const rent = movements.find(
      (e) =>
        e.signature === prior.signature &&
        e.kind === 'rent' &&
        e.source === p.source &&
        e.target === op.account,
    );
    const close = movements.find(
      (e) =>
        e.signature === op.signature &&
        e.kind === 'close' &&
        e.target === p.source &&
        e.source === op.account,
    );
    if (!rent || !close || rent.amount !== close.amount || close.amount !== l.changes[op.at])
      continue;
    const proof: Ledger = {
      id: close.id,
      changes: [],
      hits: [],
      pages: 1,
      done: true,
      account: { openings: {}, details: [] },
    };
    try {
      for (const t of page.transactions) appendAccount(proof, close, new Set([rent.id]), t);
      op.verifiedReturn =
        proof.account!.openings[rent.id] === '0' &&
        (['FIFO', 'LIFO', 'Haircut'] as const).every(
          (model) =>
            throughAccount(proof, rent, BigInt(rent.amount), model) === BigInt(close.amount),
        );
    } catch {
      op.verifiedReturn = false;
    }
  }
}
export async function extendLedgers(
  s: Snapshot,
  provider: Pick<Provider, 'rpc'> & Partial<Pick<Provider, 'history'>>,
  budget = 8,
  indexed = true,
) {
  const links = branches(s),
    { events, balance, tx } = inventory(s);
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
    const anchor = p && tx.get(p.signature);
    if (p && anchor && credits.length === ids.size) {
      const swap = conversion(anchor, p);
      if (swap) {
        if (swap.inputs.some((e) => !ids.has(e.id)))
          fail('Missing swap inputs. Run reverse trace again.');
        else l.swap = { protocol: swap.protocol, inputs: swap.inputs.map((e) => e.id) };
        l.done = true;
        continue;
      }
      const same = credits.every((e) => e.signature === p.signature);
      const mint = debitMint(p);
      const endpoint = balance(p, p.source);
      if (
        mint === 'SOL' ||
        mint === WSOL ||
        same ||
        !indexed ||
        !p.sourceOwner ||
        !endpoint ||
        BigInt(endpoint.pre) - BigInt(endpoint.post) !== BigInt(p.amount)
      ) {
        if (l.changes.length >= 49000) {
          fail('Account history limit reached.');
          continue;
        }
        l.account ??= { openings: {}, details: [] };
        const lo = Math.min(...credits.map((e) => e.slot));
        if (!same && !provider.history) throw Error('Exact account history unavailable');
        const page = same
          ? { transactions: [anchor], coverage: { cursor: undefined, status: 'complete' } }
          : await provider.history!(
              p.source,
              lo,
              p.slot,
              l.cursor,
              undefined,
              indexed ? 50 : 8,
              'desc',
              undefined,
              tx,
              true,
            );
        try {
          for (const t of page.transactions) appendAccount(l, p, ids, t);
        } catch (error) {
          fail(error instanceof Error ? error.message : 'Account replay failed');
          continue;
        }
        l.pages++;
        l.cursor = page.coverage.cursor;
        l.done = !l.cursor;
        if (l.done && (page.coverage.status !== 'complete' || l.hits.length !== ids.size + 1))
          fail('Incomplete exact account history or missing endpoint.');
        if (l.done && !l.error) await checkReturns(l, p, provider, indexed);
        continue;
      }
    }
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

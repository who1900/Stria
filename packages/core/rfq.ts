import bs58 from 'bs58';
import {
  SOL,
  SYSTEM,
  TOKEN,
  TOKEN22,
  WSOL,
  type Action,
  type Event,
  type NormalizedTransaction,
} from './types.js';

const v2 = 'fd3nMFYTQjX1yr5ER8u7tPdHJB7qt8RpDpNtLQX2Br5';
const v1 = '61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH';
// The additional deployment has the same observed account prefix and a
// different payload suffix. Its layout is explicitly marked as inferred.
const compatible = '2En5Y11SEAGLNmEezTuRUCwTyzyNReHaMbSnS5gjGsL1';
export const isRfq = (program: string) => [v2, v1, compatible].includes(program);
const token = (p: string) => p === TOKEN || p === TOKEN22;
const idlV2 = 'https://github.com/jup-ag/rfq-v2-sdk/blob/main/fill-decoder/idls/rfq_v2.json';
const idlV1 = 'https://github.com/jup-ag/rfq-webhook-toolkit/blob/main/idls/order_engine.json';

// Jupiter's fill-decoder/src/analysis.rs consumes whole lots in quote order.
// Rounding can leave some of the instruction's input budget unspent.
function quote(bytes: Uint8Array) {
  if (bytes.length < 45 || bytes[8] > 1) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u64 = (i: number) => view.getBigUint64(i, true);
  const bid = bytes[8] === 0,
    budget = u64(9),
    tick = u64(25),
    lot = u64(33),
    count = view.getUint32(41, true);
  if (!tick || !lot || bytes.length !== 45 + 16 * count) return;
  let input = 0n,
    output = 0n;
  for (let i = 45; i < bytes.length; i += 16) {
    const price = u64(i) * tick,
      available = u64(i + 8);
    if (!price || !available) return;
    const cost = bid ? price : lot,
      affordable = (budget - input) / cost;
    const filled = affordable < available ? affordable : available;
    input += cost * filled;
    output += (bid ? lot : price) * filled;
  }
  return { input, output, bid, budget };
}

type Payment = {
  from: string;
  to: string;
  source: string;
  target: string;
  mint: string;
  tokenProgram: string;
  amount: bigint;
};
function payments(program: string, bytes: Uint8Array, a: string[]) {
  const [user, maker] = a;
  if (!user || !maker || user === maker || a.length < 11) return;
  const tag = Array.from(bytes.slice(0, 8), (v) => v.toString(16).padStart(2, '0')).join('');
  if (program === v2) {
    if (
      tag !== 'ded006d19aa3365e' ||
      a.length !== 11 ||
      a[10] !== 'Sysvar1nstructions1111111111111111111111111'
    )
      return;
    const fill = quote(bytes);
    if (!fill) return;
    const i = fill.bid ? 1 : 0,
      o = 1 - i;
    return {
      input: {
        from: user,
        to: maker,
        source: a[2 + i],
        target: a[4 + i],
        mint: a[6 + i],
        tokenProgram: a[8 + i],
        amount: fill.input,
      },
      output: {
        from: maker,
        to: user,
        source: a[4 + o],
        target: a[2 + o],
        mint: a[6 + o],
        tokenProgram: a[8 + o],
        amount: fill.output,
      },
      budget: String(fill.budget),
    };
  }
  if (
    tag !== 'a860b7a35c0a28a0' ||
    a[10] !== SYSTEM ||
    !(program === compatible ? bytes.length === 40 : [32, 37].includes(bytes.length))
  )
    return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    input: {
      from: user,
      to: maker,
      source: a[2],
      target: a[3],
      mint: a[6],
      tokenProgram: a[7],
      amount: view.getBigUint64(8, true),
    },
    output: {
      from: maker,
      to: user,
      source: a[5],
      target: a[4],
      mint: a[8],
      tokenProgram: a[9],
      amount: view.getBigUint64(16, true),
    },
  };
}

// Optional token accounts in Order Engine are encoded using its own program
// address. Bind native settlement to the actual SOL payment or the temporary
// WSOL account and its close. Account rent is never part of the price.
function settle(
  p: Payment,
  program: string,
  a: string[],
  events: Event[],
  authority: Map<string, string>,
) {
  if (!token(p.tokenProgram) || p.amount <= 0n) return;
  const same = (e: Event) => BigInt(e.amount) === p.amount;
  const unique = (match: (e: Event) => boolean) => {
    const found = events.filter(match);
    return found.length === 1 ? found[0] : undefined;
  };
  const native = (from: string, to: string) =>
    unique(
      (e) =>
        e.kind === 'transfer' &&
        e.program === SYSTEM &&
        e.asset.mint === SOL.mint &&
        e.source === from &&
        e.target === to &&
        same(e),
    );
  const spl = (to: string, owner: string) =>
    unique(
      (e) =>
        e.kind === 'transfer' &&
        e.program === p.tokenProgram &&
        e.asset.mint === p.mint &&
        e.source === p.source &&
        e.sourceOwner === p.from &&
        e.target === to &&
        e.targetOwner === owner &&
        authority.get(e.path) === p.from &&
        same(e),
    );
  if (p.source !== program && p.target !== program) return spl(p.target, p.to);
  if (program === v2 || p.mint !== WSOL || p.tokenProgram !== TOKEN) return;
  if (p.source === program) {
    if (p.target === program) return native(p.from, p.to);
    const transfer = native(p.from, p.target);
    return transfer &&
      events.some(
        (e) =>
          e.kind === 'wrap' &&
          e.source === p.target &&
          e.targetOwner === p.to &&
          e.ordinal > transfer.ordinal &&
          same(e),
      )
      ? transfer
      : undefined;
  }
  const maker = a[1],
    temp = a[11],
    debit = spl(temp, maker);
  if (!debit) return;
  const unwrap = unique(
    (e) =>
      e.kind === 'unwrap' &&
      e.source === temp &&
      e.target === maker &&
      e.ordinal > debit.ordinal &&
      same(e),
  );
  if (!unwrap) return;
  if (p.to === maker) return debit;
  const payout = native(maker, p.to);
  return payout && payout.ordinal > unwrap.ordinal ? payout : undefined;
}

export function decodeRfq(tx: NormalizedTransaction, raw: any) {
  if (tx.failed) return;
  const message = raw.transaction.message;
  const signers = new Set(
    message.accountKeys.filter((k: any) => k.signer).map((k: any) => k.pubkey),
  );
  for (const { index, instructions: inner } of raw.meta.innerInstructions ?? []) {
    for (let j = -1; j < inner.length; j++) {
      const ix = j < 0 ? message.instructions[index] : inner[j];
      const program = ix?.programId;
      if (!isRfq(program) || !ix.data || !ix.accounts) continue;
      const a: string[] = ix.accounts;
      if (!signers.has(a[1]) || (j < 0 && !signers.has(a[0]))) continue;
      const pair = payments(program, bs58.decode(ix.data), a);
      if (!pair || pair.input.mint === pair.output.mint) continue;
      const depth = j < 0 ? 1 : ix.stackHeight;
      if (depth == null) continue;
      const authority = new Map<string, string>();
      let end = j + 1;
      for (; end < inner.length && inner[end].stackHeight > depth; end++) {
        if (inner[end].stackHeight === depth + 1)
          authority.set(index + '.' + end, inner[end].parsed?.info?.authority);
      }
      if (end < inner.length && inner[end].stackHeight == null) continue;
      const events = tx.events.filter((e) => authority.has(e.path));
      const input = settle(pair.input, program, a, events, authority),
        output = settle(pair.output, program, a, events, authority);
      if (!input || !output || input.ordinal >= output.ordinal) continue;
      const path = j < 0 ? String(index) : index + '.' + j;
      const action: Action = {
        id: tx.signature + ':action:' + path,
        signature: tx.signature,
        path,
        program,
        ...(j >= 0 ? { innerEnd: end } : {}),
        protocol:
          program === compatible
            ? 'Order Engine-compatible RFQ'
            : 'Jupiter RFQ ' + (program === v2 ? 'v2' : 'v1'),
        instruction: program === v2 ? 'fill_exact_in' : 'fill',
        kind: 'swap',
        accounts: {
          user: a[0],
          maker: a[1],
          user_source: input.source,
          user_destination: output.target,
        },
        args: pair.budget ? { inputBudget: pair.budget } : {},
        eventIds: events.map((e) => e.id),
        source:
          program === v2 ? idlV2 : program === v1 ? idlV1 : 'https://solscan.io/tx/' + tx.signature,
        poolSwap: {
          pool: null,
          settlement: { kind: 'rfq', address: a[1] },
          input: input.id,
          output: output.id,
          ...(program === compatible ? { inferred: true } : {}),
        },
      };
      const existing = tx.actions.find((x) => x.id === action.id);
      if (existing) Object.assign(existing, action);
      else tx.actions.push(action);
    }
  }
}

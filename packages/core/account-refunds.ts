import bs58 from 'bs58';
import { SOL, SYSTEM, TOKEN, WSOL, type NormalizedTransaction } from './types.js';
import { VAULT_LIQUID, vaultBuy } from './vault-liquid.js';

import {
  forwardedRefund,
  lifetimeEnded,
  perps,
  refundSchema,
  stateClosure,
  type Row,
} from './closure-evidence.js';
export const checksRefunds = (program: string) =>
  program === VAULT_LIQUID || !!refundSchema(program);
export function references(value: unknown, account: string): boolean {
  if (typeof value === 'object' && value !== null)
    return Object.values(value).some((v) => references(v, account));
  return value === account;
}
const ata = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
type Refund = {
  kind: 'close' | 'fee' | 'adjustment';
  path: string;
  program: string;
  source: string;
  target: string;
  amount: bigint;
  reason: string;
};
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

// https://idl.solana.com/api/idl?programId=PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu
// ClosePositionRequestEvent identifies the state and owner. Its amount is
// the position request amount, never the lamports released on closure.
function positionRequest(data: Uint8Array, a: string[], children: Row[]) {
  const tag = hex(data);
  const mint = tag === '7944a21cd82fc842' ? 7 : tag === '7a822112d32ca13a' ? 8 : -1;
  // Live V3 also has a layout with one additional account before the
  // Anchor event pair. Accept only those two positions, not an arbitrary tail.
  const authority = '37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN';
  const eventIndex = mint + 4 + (mint === 8 && a[mint + 4] !== authority ? 1 : 0);
  if (
    mint < 0 ||
    a[mint + 1] !== TOKEN ||
    a[mint + 2] !== SYSTEM ||
    a[mint + 3] !== ata ||
    a[eventIndex] !== authority ||
    a[eventIndex + 1] !== perps
  )
    return;
  const [, target, , , source, escrow] = a;
  const events = children.filter(
    ({ ix }) => ix.programId === perps && ix.accounts?.[0] === authority && ix.data,
  );
  if (events.length !== 1) return;
  const bytes = bs58.decode(events[0].ix.data);
  if (
    hex(bytes.slice(0, 16)) !== 'e445a52e51cb9a1d15225c9ee01db4f3' ||
    bytes[16] > 1 ||
    (bytes[16] && bytes[17] > 1) ||
    bytes[17 + bytes[16]] > 1
  )
    return;
  const start = 21 + bytes[16]; // optional entirePosition, executed and three u8 fields
  if (
    bytes.length !== start + 112 ||
    [source, target, a[mint]].some(
      (key, i) => bs58.encode(bytes.slice(start + i * 32, start + (i + 1) * 32)) !== key,
    )
  )
    return;
  const close = children.filter(({ ix }) => {
    const info = ix.parsed?.info;
    return (
      ix.programId === TOKEN &&
      ix.parsed?.type === 'closeAccount' &&
      info?.account === escrow &&
      info.owner === source &&
      info.destination === target
    );
  });
  if (close.length !== 1) return;
  return {
    source,
    target,
    path: close[0].path,
    reason:
      'Jupiter Perps confirmed the request closure and owner at ' +
      events[0].path +
      '. The emptied request balance matches the remaining owner credit after the separate token account closure.',
  };
}

// Direct program writes have no transfer instruction. First establish who can
// receive what from the instruction subtree, then check the aggregate against
// both sides of the SOL journal. Several closes may credit the same owner.
export function accountRefunds(
  tx: NormalizedTransaction,
  rows: Row[],
  writable: Set<string>,
  signers: Set<string>,
  lamports: (account: string, before?: number) => bigint,
): Refund[] {
  const balances = new Map(
    tx.balances.filter((b) => b.asset.mint === SOL.mint).map((b) => [b.account, b]),
  );
  const pending: Refund[] = [];
  for (const [i, row] of rows.entries()) {
    const { ix, depth } = row,
      program = ix.programId;
    if (!checksRefunds(program) || !depth || !ix.data || !ix.accounts) continue;
    const children: Row[] = [];
    let end = i + 1;
    while (end < rows.length && rows[end].depth > depth) {
      if (rows[end].depth === depth + 1) children.push(rows[end]);
      end++;
    }
    const data = bs58.decode(ix.data);
    if (program !== VAULT_LIQUID) {
      const forwarded = forwardedRefund(row, children, rows.slice(i + 1, end), tx.events, signers);
      if (forwarded) {
        pending.push({ ...forwarded, program, kind: 'adjustment' });
        continue;
      }
      const request =
        program === perps
          ? positionRequest(data, ix.accounts, children)
          : stateClosure(program, data, ix.accounts, children);
      if (!request || request.source === request.target || !balances.has(request.source)) continue;
      if (!lifetimeEnded(rows, end, program, request.source, balances.get(request.source)?.post))
        continue;
      const previous = pending
        .filter((r) => r.source === request.source)
        .reduce((sum, r) => sum + r.amount, 0n);
      const amount = lamports(request.source, i) - previous;
      if (amount <= 0n) continue;
      pending.push({ ...request, kind: 'close', program, amount });
      continue;
    }
    const buy = vaultBuy(program, data, ix.accounts);
    if (!buy) continue;
    const { buffer, solVault: source, user: target, pool } = buy;
    const creates = children.filter(({ ix }) => {
      const info = ix.parsed?.info;
      return (
        ix.programId === ata &&
        ['create', 'createIdempotent'].includes(ix.parsed?.type) &&
        info?.account === buffer &&
        info.source === target &&
        info.wallet === pool &&
        info.mint === WSOL &&
        info.tokenProgram === TOKEN
      );
    });
    const closes = children.filter(({ ix }) => {
      const info = ix.parsed?.info;
      return (
        ix.programId === TOKEN &&
        ix.parsed?.type === 'closeAccount' &&
        info?.account === buffer &&
        info.destination === source &&
        info.owner === pool
      );
    });
    if (
      creates.length !== 1 ||
      closes.length !== 1 ||
      children.indexOf(creates[0]) >= children.indexOf(closes[0])
    )
      continue;
    // Jupiter may have created this same ATA before entering BuyLst. The
    // account named as user receives the reserve even when a sponsor paid it.
    // Stop at the last lifecycle boundary so a reused address cannot lend
    // its previous funding amount to this close.
    const path = closes[0].path;
    const boundary = rows
      .slice(0, rows.indexOf(closes[0]))
      .reverse()
      .find(
        ({ ix }) =>
          (ix.programId === SYSTEM && ix.parsed?.info?.newAccount === buffer) ||
          (ix.programId === TOKEN &&
            ix.parsed?.type === 'closeAccount' &&
            ix.parsed.info?.account === buffer),
      );
    if (
      !boundary ||
      boundary.ix.programId !== SYSTEM ||
      boundary.ix.parsed?.type !== 'createAccount' ||
      boundary.ix.parsed.info.owner !== TOKEN
    )
      continue;
    const funding = boundary.ix.parsed.info;
    const rent = tx.events.find(
      (e) =>
        e.path === boundary.path &&
        e.kind === 'rent' &&
        e.source === funding.source &&
        e.target === buffer,
    );
    const principal = tx.events.find(
      (e) => e.path === path && e.kind === 'unwrap' && e.source === buffer && e.target === source,
    );
    if (
      !rent ||
      rent.amount !== String(funding.lamports) ||
      BigInt(rent.amount) <= 0n ||
      !tx.events.some(
        (e) =>
          e.path === path &&
          e.kind === 'close' &&
          e.source === buffer &&
          e.target === source &&
          e.amount === rent.amount,
      ) ||
      !principal ||
      BigInt(principal.amount) <= 0n ||
      !children.some((c) =>
        tx.events.some(
          (e) =>
            e.path === c.path &&
            e.kind === 'transfer' &&
            e.asset.mint === WSOL &&
            e.source === buy.userSource &&
            e.target === buffer &&
            e.amount === principal.amount,
        ),
      )
    )
      continue;
    pending.push({
      kind: 'close',
      path,
      program,
      source,
      target,
      amount: BigInt(rent.amount),
      reason:
        'The Vault closed a temporary WSOL account into the SOL vault. The reserve portion of the vault debit and the user credit match the reserve funded at ' +
        boundary.path +
        (funding.source === target
          ? '.'
          : ' by a different payer (' +
            funding.source +
            '). The reserve went to the user named in BuyLst.') +
        ' The purchase principal is separate.',
    });
    // BuyLst can credit the IDL's manager_fee_account directly. A shared
    // manager credit across calls cannot be apportioned from snapshots.
    const manager = buy.managerFeeAccount,
      b = balances.get(manager);
    if (!b || manager === target || manager === source) continue;
    const fee = BigInt(b.post) - lamports(manager);
    if (fee <= 0n || fee >= BigInt(principal.amount)) continue;
    const ancestors = new Set<Row>([row]);
    let level = depth;
    for (let j = i - 1; j >= 0 && level > 1; j--)
      if (rows[j].depth < level) {
        ancestors.add(rows[j]);
        level = rows[j].depth;
      }
    if (
      rows.some(
        (r) =>
          !ancestors.has(r) &&
          (r.ix.accounts?.includes(manager) || references(r.ix.parsed?.info, manager)),
      )
    )
      continue;
    pending.push({
      kind: 'fee',
      path,
      program,
      source,
      target: manager,
      amount: fee,
      reason:
        'The Vault names this manager fee account. Its credit matches the remaining SOL vault debit after the reserve return. This fee comes out of the purchase amount.',
    });
  }
  if (!pending.length) return [];
  const expected = new Map<string, bigint>();
  const invalid = new Set<string>();
  const sources = new Set(pending.map((r) => r.source));
  for (const { source, target, amount } of pending) {
    if (sources.has(target)) invalid.add(target);
    expected.set(source, (expected.get(source) ?? 0n) - amount);
    expected.set(target, (expected.get(target) ?? 0n) + amount);
  }
  for (const [key, delta] of expected) {
    const b = balances.get(key);
    if (!writable.has(key) || !b || BigInt(b.post) - lamports(key) !== delta) invalid.add(key);
  }
  // A disputed shared credit invalidates its entire component, while
  // unrelated owners with independently reconciled accounts remain usable.
  let size;
  do {
    size = invalid.size;
    for (const { source, target } of pending)
      if (invalid.has(source) || invalid.has(target)) {
        invalid.add(source);
        invalid.add(target);
      }
  } while (invalid.size !== size);
  return pending.filter((r) => !invalid.has(r.source));
}

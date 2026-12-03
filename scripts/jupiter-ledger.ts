import assert from 'node:assert/strict';
import bs58 from 'bs58';
import type { Event } from '../packages/core/types.js';

// This check reads the RPC snapshots directly. It must not consult the
// decoder's normalized balances, inferred owners, actions or warnings.
// https://solana.com/developers/docs/tokens/basics/sync-native
const native = new Map([
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'So11111111111111111111111111111111111111112'],
  ['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', '9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP'],
]);
const wrapped = new Set(native.values());

function units(value: unknown) {
  assert(
    typeof value === 'string'
      ? /^\d+$/.test(value)
      : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    'Expected an unsigned exact atomic amount. Preserve large RPC integers as strings.',
  );
  const n = BigInt(value as string | number);
  assert(n <= 0xffffffffffffffffn, 'Amount exceeds u64');
  return n;
}
function name(value: unknown): string {
  assert(
    typeof value === 'string' && value.length && !value.includes('/'),
    'Invalid account or mint',
  );
  return value;
}

/** Signed differences are observed minus journal, in atomic units. A zero
 * difference checks net accounting only, not chronology or attribution. */
export function auditLedger(raw: any, events: Event[]) {
  const meta = raw.meta,
    msg = raw.transaction.message;
  assert(meta && Array.isArray(msg.accountKeys) && msg.accountKeys.length, 'Missing RPC snapshot');
  const signature = raw.transaction.signatures?.[0];
  assert(typeof signature === 'string' && signature.length, 'Missing transaction signature');
  const compiled = typeof msg.accountKeys[0] === 'string';
  const keys: string[] = msg.accountKeys.map((k: any) => name(compiled ? k : k.pubkey));
  if (compiled && meta.loadedAddresses)
    keys.push(
      ...meta.loadedAddresses.writable.map(name),
      ...meta.loadedAddresses.readonly.map(name),
    );
  assert.equal(new Set(keys).size, keys.length, 'Duplicate account keys');
  const key = (index: number) => {
    assert(Number.isInteger(index) && index >= 0 && index < keys.length, 'Invalid account index');
    return keys[index];
  };
  const residual = new Map<string, bigint>();
  const add = (id: string, n: bigint) => residual.set(id, (residual.get(id) ?? 0n) + n);
  assert(
    Array.isArray(meta.preBalances) && Array.isArray(meta.postBalances),
    'Missing SOL snapshots',
  );
  assert.equal(meta.preBalances.length, keys.length);
  assert.equal(meta.postBalances.length, keys.length);
  keys.forEach((k, i) => add(k + '/SOL', units(meta.postBalances[i]) - units(meta.preBalances[i])));
  for (const [sign, records] of [
    [-1n, meta.preTokenBalances],
    [1n, meta.postTokenBalances],
  ] as const) {
    assert(Array.isArray(records), 'Missing token snapshots');
    const seen = new Set<number>();
    for (const b of records) {
      const account = key(b.accountIndex),
        mint = name(b.mint);
      assert(!seen.has(b.accountIndex), 'Duplicate token account in one snapshot');
      assert(mint !== 'SOL', 'Expected a token mint address');
      seen.add(b.accountIndex);
      add(account + '/' + mint, sign * units(b.uiTokenAmount.amount));
    }
  }
  const pairs = residual.size;

  // A native token account can be absent from both token snapshots. Count a
  // zero-net witness only for an observed initialization followed by closure.
  // An address can be used more than once. Never double-count the same pair.
  const opened = new Set<string>();
  function visit(ix: any) {
    const program = ix.programId ?? key(ix.programIdIndex),
      mint = native.get(program);
    if (!mint) return;
    if (ix.parsed?.type === 'batch') {
      for (const parsed of ix.parsed.info.instructions) visit({ programId: program, parsed });
      return;
    }
    let type = ix.parsed?.type,
      info = ix.parsed?.info;
    if (!type && ix.data) {
      const op = bs58.decode(ix.data)[0];
      if (![1, 9, 16, 18].includes(op)) return;
      const address = (a: string | number) => (typeof a === 'number' ? key(a) : a);
      type = op === 9 ? 'closeAccount' : 'initializeAccount';
      info = {
        account: address(ix.accounts[0]),
        mint: op === 9 ? undefined : address(ix.accounts[1]),
      };
    }
    if (
      !['initializeAccount', 'initializeAccount2', 'initializeAccount3', 'closeAccount'].includes(
        type,
      )
    )
      return;
    const account = name(info?.account),
      i = keys.indexOf(account),
      id = account + '/' + mint;
    assert(i >= 0, 'Unknown token account');
    if (type !== 'closeAccount') {
      if (info.mint === mint) opened.add(id);
      else opened.delete(id);
    } else if (
      opened.delete(id) &&
      !residual.has(id) &&
      units(meta.preBalances[i]) === 0n &&
      units(meta.postBalances[i]) === 0n
    ) {
      residual.set(id, 0n);
    }
  }
  if (!meta.err) {
    const groups = new Map<number, any[]>();
    for (const g of meta.innerInstructions ?? []) {
      assert(
        Number.isInteger(g.index) &&
          g.index >= 0 &&
          g.index < msg.instructions.length &&
          !groups.has(g.index),
        'Invalid inner instruction group',
      );
      groups.set(g.index, g.instructions);
    }
    msg.instructions.forEach((ix: any, i: number) => {
      visit(ix);
      for (const child of groups.get(i) ?? []) visit(child);
    });
  }

  // Ignore synthetic endpoints without an RPC snapshot. Wrapping credits
  // tokens backed by SOL already present. Unwrapping consumes tokens and
  // sends lamports. A WSOL transfer moves both tokens and backing lamports.
  const accounts = new Set(keys);
  const absent = new Map<string, bigint>();
  const subtract = (account: string, mint: string, n: bigint) => {
    const id = name(account) + '/' + mint;
    if (residual.has(id)) add(id, -n);
    else if (accounts.has(account)) absent.set(id, (absent.get(id) ?? 0n) - n);
  };
  const seen = new Set<string>();
  for (const e of events) {
    assert(
      typeof e.id === 'string' && e.id.length && !seen.has(e.id),
      'Missing or duplicate journal ID',
    );
    seen.add(e.id);
    assert.equal(e.signature, signature, 'Journal belongs to another transaction');
    const mint = name(e.asset.mint),
      n = units(e.amount);
    if (e.kind === 'wrap' || e.kind === 'unwrap')
      assert(wrapped.has(mint), 'Invalid native conversion mint');
    if (e.kind !== 'wrap') subtract(e.source, mint, -n);
    if (e.kind !== 'unwrap') subtract(e.target, mint, n);
    if (wrapped.has(mint) && e.kind !== 'wrap') {
      subtract(e.source, 'SOL', -n);
      subtract(e.target, 'SOL', n);
    }
  }
  const differences: [string, string][] = [];
  for (const [id, n] of [...residual, ...absent]) if (n !== 0n) differences.push([id, String(n)]);
  return { pairs, temporaryPairs: residual.size - pairs, differences };
}

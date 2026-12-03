import { SOL, TOKEN, TOKEN22, WSOL, type Event, type NormalizedTransaction } from './types.js';

type Instruction = { path: string; ix: any };

// A net WSOL delta misses a wrap followed by an unwrap in the same transaction.
// Replay temporary accounts only when the complete lifetime and backing are visible.
// Keep existing identifiers for saved selections, including a principal previously
// assigned to CloseAccount that actually left via UnwrapLamports.
export function settleNative(tx: NormalizedTransaction, rows: Instruction[]) {
  let changed = false;
  for (const b of tx.balances) {
    if (b.asset.mint !== WSOL) continue;
    const account = b.account;
    const steps = rows.filter(
      ({ ix }) =>
        [TOKEN, TOKEN22].includes(ix.programId) &&
        ((ix.parsed?.type === 'syncNative' && ix.parsed.info.account === account) ||
          (ix.parsed?.type === 'unwrapLamports' && ix.parsed.info.source === account)),
    );
    if (!steps.length) continue;
    const native = tx.balances.find((v) => v.account === account && v.asset.mint === SOL.mint);
    if (!native) continue;
    const relevant = tx.events.filter((e) => e.source === account || e.target === account);
    const closes = relevant.filter((e) => e.kind === 'close' && e.source === account);
    const rents = relevant.filter((e) => e.kind === 'rent' && e.target === account);
    const temporary =
      closes.length === 1 &&
      rents.length === 1 &&
      native.pre === '0' &&
      native.post === '0' &&
      b.pre === '0' &&
      b.post === '0';
    // A persistent reserve account can pay native SOL directly. An unknown
    // pre-existing unsynced balance makes SyncNative ambiguous there.
    if (
      !temporary &&
      (closes.length || rents.length || steps.some((r) => r.ix.parsed.type === 'syncNative'))
    )
      continue;
    const close = closes[0];
    const old = relevant.filter((e) => e.kind === 'wrap' || e.kind === 'unwrap');
    const next: Event[] = [];
    let pending = 0n,
      tokens = BigInt(b.pre),
      valid = true,
      closed = false,
      initialized = !temporary;
    const add = (path: string, kind: 'wrap' | 'unwrap', amount: bigint, target: string) => {
      if (!amount) return;
      const previous =
        old.find((e) => e.kind === kind && e.path === path) ??
        (kind === 'unwrap' &&
        old.length === 1 &&
        old[0].kind === kind &&
        old[0].target === target &&
        old[0].amount === String(amount)
          ? old[0]
          : undefined);
      next.push({
        id: previous?.id ?? tx.signature + ':' + path + ':' + kind,
        signature: tx.signature,
        slot: tx.slot,
        transactionIndex: tx.index,
        time: tx.time,
        ordinal: tx.events.length + next.length,
        path,
        kind,
        source: account,
        target,
        asset: b.asset,
        amount: String(amount),
        program: b.asset.program,
        ...(kind === 'wrap' ? { targetOwner: b.owner } : { sourceOwner: b.owner }),
        evidence: tx.signature + ' / instruction ' + path,
      });
    };
    for (const row of rows) {
      const { ix, path } = row;
      if (
        /^initializeAccount/.test(ix.parsed?.type) &&
        ix.parsed.info.account === account &&
        ix.parsed.info.mint === WSOL
      )
        initialized = true;
      for (const e of relevant) {
        if (e.path !== path || old.includes(e) || e === close || e === rents[0]) continue;
        const delta = (e.target === account ? 1n : -1n) * BigInt(e.amount);
        if (e.asset.mint === WSOL) tokens += delta;
        else if (e.asset.mint === SOL.mint) pending += delta;
      }
      if (steps.includes(row)) {
        if (!initialized || closed || pending < 0n) {
          valid = false;
          break;
        }
        if (ix.parsed.type === 'syncNative') {
          add(path, 'wrap', pending, account);
          tokens += pending;
          pending = 0n;
        } else {
          const { amount, destination } = ix.parsed.info;
          if (
            !destination ||
            !/^\d+$/.test(String(amount)) ||
            (typeof amount === 'number' && !Number.isSafeInteger(amount))
          ) {
            valid = false;
            break;
          }
          const n = BigInt(amount);
          if (n > tokens) {
            valid = false;
            break;
          }
          add(path, 'unwrap', n, destination);
          tokens -= n;
        }
      }
      if (tokens < 0n) {
        valid = false;
        break;
      }
      if (path === close?.path) {
        if (!initialized || pending !== 0n) {
          valid = false;
          break;
        }
        add(path, 'unwrap', tokens, close.target);
        tokens = 0n;
        closed = true;
      }
    }
    if (
      !valid ||
      closed !== temporary ||
      tokens !== BigInt(b.post) ||
      pending ||
      new Set(next.map((e) => e.id)).size !== next.length
    )
      continue;
    if (temporary) {
      const gross =
        BigInt(close.amount) +
        old.filter((e) => e.kind === 'unwrap').reduce((n, e) => n + BigInt(e.amount), 0n);
      const principal = next
        .filter((e) => e.kind === 'unwrap')
        .reduce((n, e) => n + BigInt(e.amount), 0n);
      if (gross - principal !== BigInt(rents[0].amount)) continue;
    } else if (BigInt(native.post) - BigInt(native.pre) !== BigInt(b.post) - BigInt(b.pre))
      continue;
    if (
      next.length === old.length &&
      next.every((e) =>
        old.some(
          (o) =>
            o.path === e.path &&
            o.kind === e.kind &&
            o.amount === e.amount &&
            o.target === e.target,
        ),
      )
    )
      continue;
    if (temporary) close.amount = rents[0].amount;
    tx.events = tx.events.filter((e) => !old.includes(e)).concat(next);
    changed = true;
  }
  return changed;
}

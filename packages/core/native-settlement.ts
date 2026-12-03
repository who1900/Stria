import {
  SOL,
  SYSTEM,
  TOKEN,
  TOKEN22,
  WSOL,
  type Event,
  type NormalizedTransaction,
  type Snapshot,
} from './types.js';

type Instruction = { path: string; ix: any; batchIndex?: number };

// An ATA program's direct System CreateAccount CPI funds exactly the minimum
// rent for that space. A same-transaction witness avoids applying today's rent
// to historical accounts, or mistaking unspent wrapped SOL for rent at close.
// solana-program/associated-token-account, program/src/tools/account.rs
function rentWitnesses(rows: Instruction[]) {
  const ata = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  const stack: any[] = [];
  const rents = new Map<number, { amount: bigint; path: string } | null>();
  for (const { ix, path } of rows) {
    const depth = path.includes('.') ? ix.stackHeight : 1;
    if (!Number.isInteger(depth) || depth < 1 || depth > stack.length + 1) {
      stack.length = 0;
      continue;
    }
    stack.length = depth - 1;
    const parent = stack.at(-1);
    stack.push(ix);
    if (
      parent?.programId !== ata ||
      !['create', 'createIdempotent'].includes(parent.parsed?.type) ||
      ix.programId !== SYSTEM ||
      ix.parsed?.type !== 'createAccount'
    )
      continue;
    const info = ix.parsed.info,
      create = parent.parsed.info;
    if (
      !info ||
      !create ||
      info.newAccount !== create.account ||
      info.owner !== create.tokenProgram ||
      info.source !== create.source ||
      !Number.isSafeInteger(info.space) ||
      !Number.isSafeInteger(info.lamports) ||
      info.lamports <= 0
    )
      continue;
    const amount = BigInt(info.lamports),
      previous = rents.get(info.space);
    if (!rents.has(info.space)) rents.set(info.space, { amount, path });
    else if (previous?.amount !== amount) rents.set(info.space, null);
  }
  return rents;
}

// A net WSOL delta misses a wrap followed by an unwrap in the same transaction.
// Replay temporary accounts only when the complete lifetime and backing are visible.
// Keep existing identifiers for saved selections, including a principal previously
// assigned to CloseAccount that actually left via UnwrapLamports.
export function settleNative(tx: NormalizedTransaction, rows: Instruction[]) {
  let changed = false;
  let witnesses: ReturnType<typeof rentWitnesses> | undefined;
  for (const b of tx.balances) {
    if (b.asset.mint !== WSOL) continue;
    const account = b.account;
    const steps = rows.filter(
      ({ ix }) =>
        [TOKEN, TOKEN22].includes(ix.programId) &&
        ((ix.parsed?.type === 'syncNative' && ix.parsed.info.account === account) ||
          (ix.parsed?.type === 'unwrapLamports' && ix.parsed.info.source === account)),
    );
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
    const rent = rents[0];
    const create =
      rent &&
      rows.find(
        (r) =>
          r.path === rent.path &&
          r.ix.programId === SYSTEM &&
          ['createAccount', 'createAccountWithSeed'].includes(r.ix.parsed?.type),
      )?.ix.parsed.info;
    const witness =
      create?.owner === b.asset.program &&
      create.newAccount === account &&
      create.source === rent.source
        ? (witnesses ??= rentWitnesses(rows)).get(create.space)
        : undefined;
    const opened = rents.length === 1 && native.pre === '0' && b.pre === '0' && !!witness;
    if (opened && BigInt(rent.amount) < witness.amount) continue;
    const funding = opened ? BigInt(rent.amount) - witness.amount : 0n;
    if (!steps.length && !opened) continue;
    // A persistent reserve account can pay native SOL directly. An unknown
    // pre-existing unsynced balance makes SyncNative ambiguous there.
    if (
      !temporary &&
      (closes.length ||
        (!opened && (rents.length || steps.some((r) => r.ix.parsed.type === 'syncNative'))))
    )
      continue;
    const close = closes[0];
    const old = relevant.filter((e) => e.kind === 'wrap' || e.kind === 'unwrap');
    const next: Event[] = [];
    let pending = 0n,
      tokens = BigInt(b.pre),
      valid = true,
      closed = false,
      initialized = !temporary && !opened;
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
      if (path === rent?.path) pending += funding;
      if (
        ix.programId === b.asset.program &&
        /^initializeAccount/.test(ix.parsed?.type) &&
        ix.parsed.info.account === account &&
        ix.parsed.info.mint === WSOL
      ) {
        if (opened) {
          if (initialized || closed || pending < 0n) {
            valid = false;
            break;
          }
          add(path, 'wrap', pending, account);
          tokens += pending;
          pending = 0n;
        }
        initialized = true;
      }
      for (const e of relevant) {
        if (
          e.path !== path ||
          e.batchIndex !== row.batchIndex ||
          old.includes(e) ||
          e === close ||
          e === rents[0]
        )
          continue;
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
      !initialized ||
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
      if (gross - principal !== BigInt(rent.amount) - funding) continue;
    } else if (
      BigInt(native.post) - BigInt(native.pre) !==
      BigInt(b.post) - BigInt(b.pre) + (opened ? witness.amount : 0n)
    )
      continue;
    if (
      !funding &&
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
    if (funding && witness) {
      const reason = ' · same-size ATA rent at instruction ' + witness.path;
      rent.amount = String(witness.amount);
      rent.evidence += reason;
      if (temporary) close.evidence += reason;
      for (const e of next) e.evidence += reason;
      // Split the actual System debit. The following initialization converts
      // the excess to WSOL. Neither operation creates a second SOL payment.
      tx.events.push({
        ...rent,
        actionId: undefined,
        id: tx.signature + ':' + rent.path + ':funding',
        kind: 'transfer',
        amount: String(funding),
        ordinal: tx.events.length,
      });
    }
    if (temporary) close.amount = rent.amount;
    tx.events = tx.events.filter((e) => !old.includes(e)).concat(next);
    changed = true;
  }
  return changed;
}

// An older map may have selected the entire account funding or close as its
// origin. Carry forward only an unambiguous full selection. Never guess which
// portion of a partial selection belonged to the reserve.
export function alignNativeOrigin(
  s: Pick<Snapshot, 'rootEventId' | 'rootAmount'>,
  transactions: NormalizedTransaction[],
) {
  if (!s.rootEventId) return;
  for (const tx of transactions) {
    const root = tx.events.find((e) => e.id === s.rootEventId);
    if (
      !root ||
      !['rent', 'close'].includes(root.kind) ||
      BigInt(s.rootAmount) <= BigInt(root.amount)
    )
      continue;
    const account = root.kind === 'rent' ? root.target : root.source;
    const funding = tx.events.find(
      (e) =>
        e.kind === 'transfer' &&
        e.target === account &&
        e.id === tx.signature + ':' + e.path + ':funding',
    );
    if (!funding) return;
    const principal =
      root.kind === 'rent'
        ? funding
        : tx.events.find(
            (e) =>
              e.kind === 'unwrap' &&
              e.path === root.path &&
              e.source === account &&
              e.target === root.target,
          );
    if (!principal || principal.path !== root.path) return;
    const gross = BigInt(principal.amount) + BigInt(root.amount);
    if (BigInt(s.rootAmount) > gross) return;
    if (BigInt(s.rootAmount) === gross) {
      s.rootEventId = principal.id;
      s.rootAmount = principal.amount;
      tx.warnings.push(
        'Trace origin now follows the principal at instruction ' +
          root.path +
          '. The account reserve is shown separately.',
      );
    } else {
      s.rootEventId = null;
      s.rootAmount = '0';
      tx.warnings.push(
        'The saved partial origin at instruction ' +
          root.path +
          ' included an account reserve. Select the principal or the reserve to resume attribution.',
      );
    }
    return;
  }
}

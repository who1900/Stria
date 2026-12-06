import {
  SOL,
  SYSTEM,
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

// A single net WSOL delta loses explicit withdrawals and can cancel an entire
// close/reopen cycle. Replay in instruction order and commit only if both the
// lamports and token ledgers reconcile. A close ends that account lifetime.
export function settleNative(tx: NormalizedTransaction, rows: Instruction[]) {
  let changed = false;
  const unresolved = new Map<string, Event[]>();
  let witnesses: ReturnType<typeof rentWitnesses> | undefined;
  const key = (r: { path: string; batchIndex?: number }) =>
    r.path + (r.batchIndex == null ? '' : '/' + r.batchIndex);
  accountLoop: for (const b of tx.balances) {
    if (b.asset.mint !== WSOL) continue;
    const account = b.account;
    const native = tx.balances.find((v) => v.account === account && v.asset.mint === SOL.mint);
    if (!native) continue;
    const relevant = tx.events.filter((e) => e.source === account || e.target === account);
    const old = relevant.filter(
      (e) => e.source === account && (e.kind === 'wrap' || e.kind === 'unwrap'),
    );
    const closes = relevant.filter((e) => e.kind === 'close' && e.source === account);
    const rents = relevant.filter((e) => e.kind === 'rent' && e.target === account);
    const steps = rows.filter(
      ({ ix }) =>
        ix.programId === b.asset.program &&
        ((ix.parsed?.type === 'syncNative' && ix.parsed.info.account === account) ||
          (ix.parsed?.type === 'unwrapLamports' && ix.parsed.info.source === account)),
    );
    if (!steps.length && !rents.length) continue;
    if (closes.length > 1 || steps.some((r) => r.ix.parsed.type === 'unwrapLamports'))
      unresolved.set(account, [...old, ...closes]);
    const existing = native.pre !== '0';
    const movements = new Map<string, Event[]>();
    for (const e of relevant) {
      if (old.includes(e) || e.source === e.target) continue;
      const k = key(e);
      if (!movements.has(k)) movements.set(k, []);
      movements.get(k)!.push(e);
    }
    let backing = BigInt(native.pre),
      tokens = BigInt(b.pre);
    let reserve = existing ? backing - tokens : undefined;
    // Immediately after a sync the difference between backing and tokens is
    // exactly the stored reserve. For accounts that stay open, undo later
    // native-only movements to recover it even if the opening SOL was unsynced.
    const lastSync = steps.filter((r) => r.ix.parsed.type === 'syncNative').at(-1);
    if (existing && !closes.length && lastSync) {
      reserve = BigInt(native.post) - BigInt(b.post);
      for (const row of rows.slice(rows.indexOf(lastSync) + 1))
        for (const e of movements.get(key(row)) ?? [])
          if (e.asset.mint === SOL.mint)
            reserve += e.source === account ? BigInt(e.amount) : -BigInt(e.amount);
      if (reserve <= 0n || reserve > backing - tokens) continue;
    }
    let initialized = existing,
      owner = b.owner;
    let reason = '',
      uncertain = false,
      initial = existing;
    const updates = new Map<Event, Partial<Event>>();
    const next: Event[] = [],
      funding: Event[] = [];
    const warning =
      'WSOL reserve on ' +
      account +
      ' · Only visible funding is counted at SyncNative. The closing SOL return may include previously unsynced funds.';
    const add = (row: Instruction, kind: 'wrap' | 'unwrap', amount: bigint, target: string) => {
      if (!amount) return;
      next.push({
        id: tx.signature + ':' + key(row) + ':' + kind,
        signature: tx.signature,
        slot: tx.slot,
        transactionIndex: tx.index,
        time: tx.time,
        ordinal: tx.events.length + next.length,
        path: row.path,
        ...(row.batchIndex == null ? {} : { batchIndex: row.batchIndex }),
        kind,
        source: account,
        target,
        asset: b.asset,
        amount: String(amount),
        program: b.asset.program,
        ...(kind === 'wrap' ? { targetOwner: owner } : { sourceOwner: owner }),
        ...(kind === 'wrap' && uncertain ? { warning } : {}),
        evidence: tx.signature + ' / instruction ' + key(row) + reason,
      });
    };
    for (const row of rows) {
      const { ix, path } = row;
      for (const e of movements.get(key(row)) ?? []) {
        const n = BigInt(e.amount);
        if (rents.includes(e)) {
          const create = ix.parsed?.info;
          if (
            initialized ||
            reserve !== undefined ||
            backing ||
            ix.programId !== SYSTEM ||
            !['createAccount', 'createAccountWithSeed'].includes(ix.parsed?.type) ||
            create.owner !== b.asset.program ||
            create.newAccount !== account ||
            create.source !== e.source
          )
            continue accountLoop;
          const witness = (witnesses ??= rentWitnesses(rows)).get(create.space);
          if (witness && n < witness.amount) continue accountLoop;
          reserve = witness?.amount ?? n;
          backing += n;
          if (witness && n > reserve) {
            reason = ' · same-size ATA rent at instruction ' + witness.path;
            updates.set(e, { amount: String(reserve), evidence: e.evidence + reason });
            funding.push({
              ...e,
              actionId: undefined,
              id: tx.signature + ':' + path + ':funding',
              kind: 'transfer',
              amount: String(n - reserve),
              evidence: e.evidence + reason,
              ordinal: tx.events.length + funding.length,
            });
          }
        } else if (closes.includes(e)) {
          if (
            !initialized ||
            reserve === undefined ||
            backing - tokens < reserve ||
            ix.programId !== b.asset.program ||
            ix.parsed?.type !== 'closeAccount' ||
            ix.parsed.info.account !== account ||
            ix.parsed.info.destination !== e.target
          )
            continue accountLoop;
          add(row, 'unwrap', tokens, e.target);
          updates.set(e, {
            amount: String(backing - tokens),
            evidence: e.evidence + reason,
            ...(uncertain ? { warning } : {}),
          });
          initialized = false;
          initial = false;
          uncertain = false;
          reason = '';
          reserve = undefined;
          backing = 0n;
          tokens = 0n;
        } else if (e.asset.mint === SOL.mint || e.asset.mint === WSOL) {
          const delta = e.target === account ? n : -n;
          backing += delta;
          if (e.asset.mint === WSOL) tokens += delta;
        }
      }
      if (
        ix.programId === b.asset.program &&
        /^initializeAccount/.test(ix.parsed?.type) &&
        ix.parsed.info.account === account
      ) {
        if (
          initialized ||
          reserve === undefined ||
          ix.parsed.info.mint !== WSOL ||
          backing < reserve
        )
          continue accountLoop;
        owner = ix.parsed.info.owner;
        initialized = true;
        tokens = backing - reserve;
        add(row, 'wrap', tokens, account);
      }
      if (steps.includes(row)) {
        if (!initialized || reserve === undefined) continue accountLoop;
        if (ix.parsed.type === 'syncNative') {
          // Pre-existing native backing includes rent and possibly unsynced SOL.
          // If the account closes we cannot distinguish the two retrospectively.
          uncertain = initial && closes.length > 0;
          const n = backing - reserve - tokens;
          if (n < 0n) continue accountLoop;
          add(row, 'wrap', n, account);
          tokens += n;
        } else {
          const { amount, destination } = ix.parsed.info;
          // SPL UnwrapLamports without an amount withdraws the entire token balance.
          if (
            !destination ||
            destination === account ||
            !tx.balances.some((v) => v.account === destination && v.asset.mint === SOL.mint) ||
            (amount != null &&
              (!/^\d+$/.test(String(amount)) ||
                (typeof amount === 'number' && !Number.isSafeInteger(amount)))) ||
            (amount == null && uncertain)
          )
            continue accountLoop;
          const n = amount == null ? tokens : BigInt(amount);
          if (n > tokens) continue accountLoop;
          add(row, 'unwrap', n, destination);
          backing -= n;
          tokens -= n;
        }
      }
      if (tokens < 0n || backing < tokens + (reserve ?? 0n)) continue accountLoop;
    }
    if (
      backing !== BigInt(native.post) ||
      tokens !== BigInt(b.post) ||
      (!initialized && reserve !== undefined)
    )
      continue;
    // Preserve the identity of a previously misplaced withdrawal when the
    // same amount went to the same recipient at a different instruction.
    const remaining = new Set(next);
    const unmatched = new Set(old);
    const bind = (o: Event, e: Event) => {
      e.id = o.id;
      remaining.delete(e);
      unmatched.delete(o);
    };
    const matches = (o: Event, e: Event) =>
      o.kind === e.kind && o.target === e.target && o.amount === e.amount;
    for (const o of unmatched) {
      const e = next.find((e) => remaining.has(e) && key(o) === key(e) && matches(o, e));
      if (e) bind(o, e);
    }
    for (const o of unmatched) {
      const candidates = [...remaining].filter((e) => matches(o, e));
      if (candidates.length === 1) bind(o, candidates[0]);
    }
    for (const o of unmatched) {
      const e = next.find(
        (e) => remaining.has(e) && key(o) === key(e) && o.kind === e.kind && o.target === e.target,
      );
      if (e) bind(o, e);
    }
    // A net placeholder at close may name the wrong destination entirely.
    // Never keep its ID on an unrelated payment to another recipient.
    if (new Set(next.map((e) => e.id)).size !== next.length) continue;
    unresolved.delete(account);
    if (
      !funding.length &&
      !unmatched.size &&
      !remaining.size &&
      [...updates].every(
        ([e, patch]) => patch.amount === e.amount && patch.warning === e.warning,
      ) &&
      next.every((e) =>
        old.some(
          (o) => o.id === e.id && key(o) === key(e) && matches(o, e) && o.warning === e.warning,
        ),
      )
    )
      continue;
    for (const [e, patch] of updates) {
      Object.assign(e, patch);
      if (patch.warning && !tx.warnings.includes(patch.warning)) tx.warnings.push(patch.warning);
    }
    tx.events = tx.events.filter((e) => !old.includes(e)).concat(funding, next);
    changed = true;
  }
  for (const [account, estimates] of unresolved) {
    const warning =
      'Unverified WSOL replay on ' +
      account +
      ' · The withdrawals could not be reconciled in instruction order. Net amounts alone cannot identify their timing or recipients.';
    if (!tx.warnings.includes(warning)) tx.warnings.push(warning);
    for (const e of estimates) e.warning ??= warning;
  }
  return changed;
}

// An older map may have selected the entire account funding or close as its
// origin. Carry forward only an unambiguous full selection. Never guess which
// portion of a partial selection belonged to the reserve.
export function alignNativeOrigin(
  s: Pick<Snapshot, 'rootEventId' | 'rootAmount'> & Partial<Pick<Snapshot, 'comments' | 'view'>>,
  transactions: NormalizedTransaction[],
) {
  for (const tx of transactions) {
    for (const [retired, actual] of Object.entries(tx.replacedFees ?? {})) {
      // The payer changed. Preserve notes, but require a deliberate new
      // selection before using that different payer as the trace origin.
      const attached = s.comments?.filter((c) => c.eventId === retired) ?? [];
      for (const note of attached) note.eventId = actual;
      if (s.view)
        for (const key of [
          'focusEvents',
          'marketEvents',
          'pinnedEvents',
          'contextEventIds',
          'comparisonInputs',
          'connectionPath',
        ] as const) {
          const ids = s.view[key];
          if (!ids?.includes(retired)) continue;
          if (key === 'connectionPath') delete s.view[key];
          else s.view[key] = [...new Set(ids.map((id) => (id === retired ? actual : id)))];
        }
      const selected = s.rootEventId === retired;
      if (selected) {
        s.rootEventId = null;
        s.rootAmount = '0';
      }
      if (selected || attached.length)
        tx.warnings.push(
          'The saved duplicate fee was removed. Notes follow the recorded payment. Check its payer before tracing.',
        );
    }
  }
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
        e.path === root.path &&
        e.id === tx.signature + ':' + e.path + ':funding',
    );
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
    // An old close may have included earlier explicit withdrawals. Only a
    // principal at the selected instruction can replace that gross selection.
    const earlierWithdrawal =
      root.kind === 'close' &&
      tx.events.some(
        (e) => e.kind === 'unwrap' && e.source === account && e.ordinal < root.ordinal,
      );
    if (!principal && !earlierWithdrawal) return;
    const gross = BigInt(principal?.amount ?? '0') + BigInt(root.amount);
    if (BigInt(s.rootAmount) > gross && !earlierWithdrawal) return;
    if (principal && BigInt(s.rootAmount) === gross) {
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
          ' spans separate movements. Select the intended movement to resume attribution.',
      );
    }
    return;
  }
}

import bs58 from 'bs58';
import { SOL, SYSTEM, WSOL, type Event, type NormalizedTransaction } from './types.js';

const stake = 'Stake11111111111111111111111111111111111111';
const curve = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const pumpSwap = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const yolo = 'yoLovHV5eT4DNPMG2Bu1NLmq8nVygEAPrNT1Rx6vWFA';

function units(n: unknown) {
  if (typeof n === 'number' && !Number.isSafeInteger(n)) return;
  if ((typeof n === 'string' || typeof n === 'number') && /^\d+$/.test(String(n))) return BigInt(n);
}

function tag(ix: any, length = 8) {
  if (typeof ix?.data !== 'string') return '';
  return Array.from(bs58.decode(ix.data).slice(0, length), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

// Direct lamport writes by program-owned accounts are absent from System
// transfer instructions. Use the specific instruction or event as evidence.
// Never create a payment solely from opposed unexplained balance changes.
export function decodeNativeAdjustments(tx: NormalizedTransaction, raw: any): boolean {
  if (tx.failed) return false;
  const msg = raw.transaction.message;
  if (!msg.instructions?.length) return false;
  const groups = new Map<number, any[]>(
    (raw.meta.innerInstructions ?? []).map((g: any) => [g.index, g.instructions]),
  );
  const rows = msg.instructions.flatMap((ix: any, index: number) => [
    { ix, path: String(index), depth: 1 },
    ...(groups.get(index) ?? []).map((child: any, i: number) => ({
      ix: child,
      path: index + '.' + i,
      depth: child.stackHeight,
    })),
  ]) as { ix: any; path: string; depth: number }[];
  if (!rows.some((r) => [stake, curve, pumpSwap, yolo].includes(r.ix.programId))) return false;
  const positions = new Map(rows.map((r, i) => [r.path, i]));
  const actions = new Map(tx.actions.map((a) => [a.path, a]));
  const balances = new Map(
    tx.balances.filter((b) => b.asset.mint === SOL.mint).map((b) => [b.account, b]),
  );
  let changed = false;
  const emit = (
    path: string,
    program: string,
    kind: Event['kind'],
    source: string,
    target: string,
    n: bigint,
    actionId?: string,
    warning?: string,
  ) => {
    if (
      !source ||
      !target ||
      source === target ||
      n <= 0n ||
      !balances.has(source) ||
      !balances.has(target)
    )
      return;
    const id = tx.signature + ':' + path + ':native-' + kind;
    if (tx.events.some((e) => e.id === id)) return;
    tx.events.push({
      id,
      signature: tx.signature,
      slot: tx.slot,
      transactionIndex: tx.index,
      time: tx.time,
      ordinal: tx.events.length,
      path,
      kind,
      program,
      source,
      target,
      amount: String(n),
      asset: SOL,
      evidence: tx.signature + ' / instruction ' + path,
      ...(actionId ? { actionId } : {}),
      ...(warning ? { warning } : {}),
    });
    const action = actionId && tx.actions.find((a) => a.id === actionId);
    if (action && !action.eventIds.includes(id)) action.eventIds.push(id);
    if (warning && !tx.warnings.includes(warning)) tx.warnings.push(warning);
    changed = true;
  };
  // Replay the amount available at the actual close. The same accumulator
  // may be reopened and funded again later in this transaction.
  const lamports = (account: string, before = Infinity) => {
    let total = BigInt(balances.get(account)!.pre);
    for (const e of tx.events) {
      if (
        (positions.get(e.path) ?? -1) >= before ||
        e.kind === 'wrap' ||
        ![SOL.mint, WSOL].includes(e.asset.mint)
      )
        continue;
      if (e.source === account) total -= BigInt(e.amount);
      if (e.target === account) total += BigInt(e.amount);
    }
    return total;
  };
  for (const [i, { ix, path, depth }] of rows.entries()) {
    const program = ix.programId;
    if (program === stake && ix.parsed?.type === 'withdraw') {
      const info = ix.parsed.info,
        n = units(info?.lamports);
      if (n && info.withdrawAuthority)
        emit(path, program, 'transfer', info.stakeAccount, info.destination, n);
    }
    if (program !== curve && program !== pumpSwap) continue;
    const parent = actions.get(path);
    if (!parent || parent.program !== program || !depth || !parent.accounts.event_authority)
      continue;
    const a = parent.accounts;
    // Both Pump IDLs emit an Anchor event directly inside the named call.
    // Do not borrow a sibling's event when a transaction trades several times.
    for (let j = i + 1; j < rows.length && rows[j].depth > depth; j++) {
      const child = rows[j];
      if (
        child.depth !== depth + 1 ||
        child.ix.programId !== program ||
        child.ix.accounts?.[0] !== a.event_authority
      )
        continue;
      const event = actions.get(child.path);
      if (!event || event.program !== program || event.args.user !== a.user) continue;
      if (
        parent.instruction === 'close_user_volume_accumulator' &&
        event.instruction === 'CloseUserVolumeAccumulatorEvent'
      ) {
        const account = a.user_volume_accumulator;
        if (balances.get(account)?.post === '0')
          emit(path, program, 'close', account, a.user, lamports(account, i), parent.id);
      }
      if (
        program === curve &&
        parent.instruction.startsWith('buy') &&
        event.instruction === 'TradeEvent' &&
        event.args.is_buy === true &&
        event.args.mint === a.base_mint &&
        [WSOL, SYSTEM].includes(a.quote_mint) &&
        [WSOL, SYSTEM].includes(String(event.args.quote_mint))
      ) {
        const amount = units(event.args.buyback_fee),
          fee = units(event.args.fee);
        if (amount && fee && amount <= fee && a.buyback_fee_recipient !== SYSTEM)
          emit(
            child.path,
            program,
            'fee',
            a.bonding_curve,
            a.buyback_fee_recipient,
            amount,
            parent.id,
          );
      }
    }
  }
  // Jupiter YOLO uses a short-lived pre-swap account. Its close has no
  // separate transfer instruction or published IDL. Report an inferred refund
  // only for the matched lifecycle and amount funded by the same signer.
  for (const [index, start] of msg.instructions.entries()) {
    if (
      start.programId !== yolo ||
      tag(start) !== '5eef84ddc1a309cb' ||
      start.accounts?.length !== 5
    )
      continue;
    const [payer, temp, token] = start.accounts;
    if (!msg.accountKeys.some((k: any) => k.pubkey === payer && k.signer && k.writable)) continue;
    if (balances.get(temp)?.pre !== '0' || balances.get(temp)?.post !== '0') continue;
    const created = groups
      .get(index)
      ?.filter(
        (x) =>
          x.programId === SYSTEM &&
          x.stackHeight === 2 &&
          x.parsed?.type === 'createAccount' &&
          x.parsed.info.newAccount === temp,
      );
    if (created?.length !== 1) continue;
    const info = created[0].parsed.info,
      n = units(info.lamports);
    if (!n || info.owner !== yolo || info.source !== payer) continue;
    const uses = msg.instructions.filter((x: any) => x.accounts?.includes(temp));
    if (uses.length !== 2 || uses[0] !== start) continue;
    const finish = uses[1];
    if (
      finish.programId !== yolo ||
      tag(finish) !== '08ef3dc15e9087a8' ||
      finish.accounts[0] !== payer ||
      finish.accounts[8] !== token ||
      finish.accounts[9] !== temp
    )
      continue;
    const end = msg.instructions.indexOf(finish);
    const confirmations = groups
      .get(end)
      ?.filter(
        (x) =>
          x.programId === yolo &&
          x.stackHeight === 2 &&
          x.accounts?.[0] === finish.accounts[13] &&
          tag(x, 16) === 'e445a52e51cb9a1dd01500d0e9956df6',
      );
    if (
      confirmations?.length !== 1 ||
      bs58.encode(bs58.decode(confirmations[0].data).slice(49, 81)) !== payer
    )
      continue;
    if (
      !balances.has(payer) ||
      lamports(temp) !== n ||
      lamports(payer) + n !== BigInt(balances.get(payer)!.post)
    )
      continue;
    const path = String(end);
    emit(
      path,
      yolo,
      'close',
      temp,
      payer,
      n,
      undefined,
      'Inferred rent refund at instruction ' +
        path +
        ' · Jupiter YOLO appears to have returned the temporary account funding to its signer. The creation amount and signer credit match. No separate transfer was emitted.',
    );
  }
  return changed;
}

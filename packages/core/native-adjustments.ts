import bs58 from 'bs58';
import { accountRefunds, checksRefunds, references } from './account-refunds.js';
import { lifetimeEnded } from './closure-evidence.js';
import {
  SOL,
  SYSTEM,
  TOKEN,
  TOKEN22,
  WSOL,
  type Event,
  type NormalizedTransaction,
} from './types.js';

const stake = 'Stake11111111111111111111111111111111111111';
const curve = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const pumpSwap = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const yolo = 'yoLovHV5eT4DNPMG2Bu1NLmq8nVygEAPrNT1Rx6vWFA';
const limitOrder = '6Vo3245eszAb5wuqEMw8mGdbfRUdKbHhDHP5LcaGuTAB';
const knownPrograms = new Set([stake, curve, pumpSwap, yolo, limitOrder]);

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
  const candidates = rows.filter(
    ({ ix, depth }) =>
      depth === 2 &&
      ix.programId === SYSTEM &&
      ix.parsed?.type === 'createAccount' &&
      ix.parsed.info?.owner &&
      !knownPrograms.has(ix.parsed.info.owner) &&
      ![SYSTEM, TOKEN, TOKEN22].includes(ix.parsed.info.owner),
  );
  const checkRefunds = rows.some(({ ix }) => checksRefunds(ix.programId));
  if (!checkRefunds && !candidates.length && !rows.some((r) => knownPrograms.has(r.ix.programId)))
    return false;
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
    inferredAt?: 'last use' | 'related closure',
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
      evidence:
        tx.signature +
        (inferredAt ? ' / inferred at ' + inferredAt + ' ' : ' / instruction ') +
        path,
      ...(actionId ? { actionId } : {}),
      ...(warning ? { warning } : {}),
    });
    const action = actionId && tx.actions.find((a) => a.id === actionId);
    if (action && !action.eventIds.includes(id)) action.eventIds.push(id);
    if (warning && !tx.warnings.includes(warning)) {
      // Keep this transaction-wide inference ahead of later route diagnostics,
      // including when upgrading a snapshot that already has those diagnostics.
      if (inferredAt) tx.warnings.unshift(warning);
      else tx.warnings.push(warning);
    }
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
        if (
          ix.accounts?.[3] === program &&
          lifetimeEnded(rows, j + 1, program, account, balances.get(account)?.post)
        )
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
        if (amount && fee && amount <= fee && a.buyback_fee_recipient !== SYSTEM) {
          // TradeEvent reports the fee even when the buyer already paid it
          // via System CPI. Check both complete journals before retiring a
          // redundant synthetic entry from a saved transaction.
          const target = a.buyback_fee_recipient,
            curveAccount = a.bonding_curve;
          const id = tx.signature + ':' + child.path + ':native-fee';
          const old = tx.events.find((e) => e.id === id);
          const direct = tx.events.filter((e) => {
            const k = positions.get(e.path);
            return (
              k !== undefined &&
              k > i &&
              k < j &&
              rows[k].depth === depth + 1 &&
              e.kind === 'transfer' &&
              e.program === SYSTEM &&
              e.asset.mint === SOL.mint &&
              e.target === target &&
              e.amount === String(amount)
            );
          });
          if (
            balances.has(curveAccount) &&
            balances.has(target) &&
            direct.length === 1 &&
            (!old ||
              (old.source === curveAccount &&
                old.target === target &&
                old.amount === String(amount)))
          ) {
            const extra = old ? amount : 0n;
            if (
              String(lamports(curveAccount, rows.length) + extra) ===
                balances.get(curveAccount)?.post &&
              String(lamports(target, rows.length) - extra) === balances.get(target)?.post
            ) {
              if (old) {
                tx.events = tx.events.filter((e) => e !== old);
                for (const action of tx.actions)
                  action.eventIds = action.eventIds.filter((key) => key !== id);
                (tx.replacedFees ??= {})[id] = direct[0].id;
                changed = true;
              }
              continue;
            }
          }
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
  // ExecuteLimitOrder can close its own state without a System transfer.
  // The layout is inferred. Require both escrow closures, exclusive use of
  // the writable order account and an exact, otherwise unexplained signer credit.
  for (const [index, ix] of msg.instructions.entries()) {
    if (ix.programId !== limitOrder || tag(ix) !== '34213c1e2f642816' || !ix.accounts) continue;
    const [payer, , mintIn, mintOut, , order, authority, base, input, quote, output] = ix.accounts;
    if (
      !order ||
      mintIn !== base ||
      mintOut !== quote ||
      input === output ||
      !msg.accountKeys.some((k: any) => k.pubkey === payer && k.signer && k.writable) ||
      !msg.accountKeys.some((k: any) => k.pubkey === order && !k.signer && k.writable)
    )
      continue;
    const state = balances.get(order),
      signer = balances.get(payer);
    if (!state || !signer || state.post !== '0' || BigInt(state.pre) <= 0n) continue;
    if (
      rows.some(
        (r) =>
          r.ix !== ix && (r.ix.accounts?.includes(order) || references(r.ix.parsed?.info, order)),
      )
    )
      continue;
    const closes = (account: string, mint: string) => {
      if (
        !tx.balances.some(
          (b) =>
            b.account === account &&
            b.owner === authority &&
            b.asset.mint === mint &&
            b.post === '0',
        )
      )
        return false;
      return (
        groups.get(index)?.filter((child) => {
          const info = child.parsed?.info;
          return (
            [TOKEN, TOKEN22].includes(child.programId) &&
            child.stackHeight === 2 &&
            child.parsed?.type === 'closeAccount' &&
            info?.account === account &&
            info.owner === authority &&
            info.destination === payer
          );
        }).length === 1
      );
    };
    const n = BigInt(state.pre);
    if (
      !closes(input, base) ||
      !closes(output, quote) ||
      lamports(order) !== n ||
      lamports(payer) + n !== BigInt(signer.post)
    )
      continue;
    const path = String(index);
    emit(
      path,
      limitOrder,
      'close',
      order,
      payer,
      n,
      undefined,
      'Inferred rent refund at instruction ' +
        path +
        ' · ExecuteLimitOrder closed both token accounts to the signer. The order account emptied and the remaining signer credit matches it exactly. No separate SOL transfer was emitted.',
    );
  }
  // A program can directly debit an account it owns. A zero final balance
  // proves the account emptied, but cannot prove a particular direct write.
  // Attribute only the net return of the original funding, at the final use.
  // Do not infer how much of the funding was the rent-exempt reserve.
  for (const { ix, path } of candidates) {
    const {
      source: payer,
      newAccount: temp,
      owner: program,
      space,
      lamports: amount,
    } = ix.parsed.info;
    const n = units(amount),
      state = balances.get(temp),
      signer = balances.get(payer);
    if (
      !n ||
      !Number.isSafeInteger(space) ||
      space <= 0 ||
      !signer ||
      msg.accountKeys.filter((k: any) => k.signer).length !== 1 ||
      state?.pre !== '0' ||
      state.post !== '0' ||
      !msg.accountKeys.some((k: any) => k.pubkey === payer && k.signer && k.writable) ||
      !msg.accountKeys.some((k: any) => k.pubkey === temp && !k.signer && k.writable)
    )
      continue;
    const first = Number(path.split('.')[0]);
    const uses = rows.filter(
      (r) => r.ix !== ix && (references(r.ix.accounts, temp) || references(r.ix.parsed, temp)),
    );
    if (
      uses.length !== 2 ||
      uses[0].path !== String(first) ||
      uses.some(
        (r) => r.depth !== 1 || r.ix.programId !== program || !r.ix.accounts?.includes(payer),
      ) ||
      rows.filter((r) => r.ix.programId === program).length !== 2
    )
      continue;
    const last = Number(uses[1].path);
    const logs: string[] = raw.meta.logMessages ?? [];
    if (
      last <= first ||
      groups.get(first)?.length !== 1 ||
      logs.filter((x) => x === 'Program ' + program + ' invoke [1]').length !== 2 ||
      logs.filter((x) => x === 'Program ' + program + ' success').length !== 2
    )
      continue;
    // Any extra activity involving the temporary account, an opaque CPI
    // at closing, or another unexplained balance makes the pairing ambiguous.
    if (
      (groups.get(last) ?? []).some((x, i) => {
        const info = x.parsed?.info;
        return (
          x.stackHeight !== 2 ||
          x.programId !== SYSTEM ||
          x.parsed?.type !== 'transfer' ||
          info?.source !== payer ||
          !tx.events.some(
            (e) =>
              e.path === last + '.' + i &&
              e.source === payer &&
              e.target === info.destination &&
              e.asset.mint === SOL.mint &&
              e.amount === String(info.lamports),
          )
        );
      })
    )
      continue;
    const funding = tx.events.filter((e) => e.source === temp || e.target === temp);
    if (
      funding.length !== 1 ||
      funding[0].path !== path ||
      funding[0].kind !== 'rent' ||
      funding[0].source !== payer ||
      funding[0].target !== temp ||
      funding[0].amount !== String(n) ||
      lamports(temp) !== n ||
      lamports(payer) + n !== BigInt(signer.post) ||
      [...balances.values()].some(
        (b) => b.account !== temp && b.account !== payer && lamports(b.account) !== BigInt(b.post),
      )
    )
      continue;
    emit(
      String(last),
      program,
      'close',
      temp,
      payer,
      n,
      undefined,
      'Inferred temporary account refund · The signer funded this program account at ' +
        path +
        '. It ended empty and the only unexplained credit exactly matches its funding. Shown at its last use (' +
        last +
        '). No explicit return transfer establishes the exact timing.',
      'last use',
    );
  }
  if (checkRefunds) {
    const writable = new Set<string>(
      msg.accountKeys.filter((k: any) => k.writable).map((k: any) => k.pubkey),
    );
    const signers = new Set<string>(
      msg.accountKeys.filter((k: any) => k.signer).map((k: any) => k.pubkey),
    );
    for (const r of accountRefunds(tx, rows, writable, signers, lamports))
      emit(
        r.path,
        r.program,
        r.kind,
        r.source,
        r.target,
        r.amount,
        undefined,
        (r.kind === 'fee' ? 'Inferred manager fee · ' : 'Inferred account refund · ') +
          r.reason +
          ' No separate transfer was emitted. Shown at the related closure.',
        'related closure',
      );
  }
  return changed;
}

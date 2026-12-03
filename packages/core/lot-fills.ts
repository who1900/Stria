import bs58 from 'bs58';
import { manifest, otherLayout } from './other-markets.js';
import { JUPITER } from './pool-routers.js';
import type { Action, Event, NormalizedTransaction } from './types.js';

/** All quantities are atomic. The remainder was not spent by this leg. */
export interface BookBudget {
  budget: string;
  spent: string;
  remainder: string;
  source: string;
  evidence: string;
}
export interface LotFill extends BookBudget {
  lots: string;
  lotAsset: 'input' | 'output';
  lotAmount: string;
  costPerLot?: string;
}

const phoenix = 'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY';
const archer = 'Archer8kgiavM61GyusMzaaS2ft5sALtNsD1HxkUPMhy';
const pubkey = (b: Buffer, i: number) => bs58.encode(b.subarray(i, i + 32));
const uint = (b: Buffer, i: number) => b.readBigUInt64LE(i);
type Proof = Omit<LotFill, 'budget' | 'spent' | 'remainder'>;
type Call = { path: string; program: string; accounts: string[]; ix: any };

// Token-ledger routes spend the change since the last snapshot of this exact
// account. Pre-existing inventory and later credits are not part of the budget.
function ledgerBudget(tx: NormalizedTransaction, calls: Call[], router: Action, input: Event) {
  const shared = router.instruction === 'shared_accounts_route_with_token_ledger';
  if (!shared && router.instruction !== 'route_with_token_ledger') return;
  const end = calls.findIndex((c) => c.path === router.path);
  if (end < 0) return;
  const ledger = calls[end].accounts[shared ? 11 : 7],
    source = calls[end].accounts[shared ? 3 : 2];
  if (!ledger || !source) return;
  let start = end - 1;
  for (; start >= 0; start--) {
    const c = calls[start];
    if (c.program !== JUPITER || c.accounts[0] !== ledger || !c.ix.data) continue;
    const data = bs58.decodeUnsafe(c.ix.data);
    if (data && Buffer.from(data).toString('hex').startsWith('e455b9704e4f4d02')) break;
  }
  if (start < 0) return;
  const snapshot = calls[start];
  if (bs58.decode(snapshot.ix.data).length !== 8 || snapshot.accounts[1] !== source) return;
  const range = new Set(calls.slice(start + 1, end).map((c) => c.path));
  const balance = tx.balances.find((b) => b.account === source && b.asset.id === input.asset.id);
  if (!balance) return;
  let delta = 0n,
    ending = BigInt(balance.pre);
  for (const e of tx.events) {
    if (e.asset.id !== input.asset.id || (e.source !== source && e.target !== source)) continue;
    if (e.kind !== 'transfer') return;
    const change =
      (e.target === source ? BigInt(e.amount) : 0n) - (e.source === source ? BigInt(e.amount) : 0n);
    if (range.has(e.path)) delta += change;
    ending += change;
  }
  if (String(ending) !== balance.post || delta <= 0n) return;
  if (input.source !== source) {
    if (!shared || input.source !== calls[end].accounts[4]) return;
    const spend = calls.findIndex((c) => c.path === input.path);
    if (spend <= end) return;
    const before = new Set(calls.slice(end + 1, spend).map((c) => c.path));
    if (
      !tx.events.some(
        (e) =>
          before.has(e.path) &&
          e.source === source &&
          e.target === input.source &&
          e.asset.id === input.asset.id &&
          e.amount === String(delta),
      )
    )
      return;
  }
  return {
    amount: String(delta),
    evidence: 'Jupiter token ledger · change between ' + snapshot.path + ' and ' + router.path,
  };
}

// A small difference alone proves nothing. Require the input token account to
// reconcile, and a full-size Jupiter step funded by the route or its previous hop.
function funded(
  tx: NormalizedTransaction,
  action: Action,
  input: Event,
  budget: string,
  ordered: Call[],
) {
  const balance = tx.balances.find(
    (b) => b.account === input.source && b.asset.id === input.asset.id,
  );
  if (!balance) return false;
  let amount = BigInt(balance.pre);
  for (const e of tx.events) {
    if (e.asset.id !== input.asset.id || (e.source !== input.source && e.target !== input.source))
      continue;
    if (e.kind !== 'transfer' || (e === input && amount < BigInt(budget))) return false;
    if (e.source === input.source) amount -= BigInt(e.amount);
    if (e.target === input.source) amount += BigInt(e.amount);
  }
  if (String(amount) !== balance.post) return false;
  const router = tx.actions.find(
    (a) =>
      a.program === JUPITER &&
      a.args.jupiterSchema &&
      (a.args.marketCalls as Record<string, string>)?.[action.path] === action.program,
  );
  const plan = router?.args.route_plan;
  if (!router || !Array.isArray(plan)) return false;
  const calls = Object.keys(router.args.marketCalls as object).sort(
    (a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]),
  );
  const i = calls.indexOf(action.path),
    step = plan[i];
  if (calls.length !== plan.length || !(step?.percent === '100' || step?.bps === '10000'))
    return false;
  if (!i) {
    if (step.input_index !== '0') return false;
    if (router.args.in_amount !== undefined) return router.args.in_amount === budget;
    const ledger = ledgerBudget(tx, ordered, router, input);
    return ledger?.amount === budget && ledger.evidence;
  }
  if (plan[i - 1].output_index !== step.input_index) return false;
  const prior = tx.actions.find((a) => a.path === calls[i - 1])?.poolSwap;
  const credit = tx.events.find((e) => e.id === prior?.output);
  return (
    prior?.jupiterEvent?.outputAmount === budget &&
    credit?.amount === budget &&
    credit.target === input.source &&
    credit.asset.id === input.asset.id &&
    credit.ordinal < input.ordinal
  );
}

// Phoenix Swap / ImmediateOrCancel ask, no limit price or deposited funds.
// Derive lot size from SPL settlement and the venue's own filled lot count.
function phoenixAsk(
  packet: Buffer,
  log: Buffer,
  path: string,
  slot: number,
  action: Action,
  spent: bigint,
  received: bigint,
  budget: bigint,
): Proof | undefined {
  // Legacy encoding can omit the two trailing None expiry options.
  if (
    !(packet.length >= 55 && packet.length <= 57 && packet.subarray(55).every((v) => v === 0)) ||
    packet.readUInt32LE(0) !== 0x010200 ||
    uint(packet, 12) !== 0n ||
    packet[37] !== 0 ||
    packet[54] !== 0
  )
    return;
  // Log instruction, Header event, Swap instruction, then indexed Fill events and one FillSummary.
  if (
    log.length < 93 ||
    log[0] !== 15 ||
    log[1] !== 1 ||
    log[2] !== 0 ||
    uint(log, 19) !== BigInt(slot) ||
    pubkey(log, 27) !== action.poolSwap?.pool ||
    pubkey(log, 59) !== action.accounts.user
  )
    return;
  const count = log.readUInt16LE(91) - 1;
  if (count < 1 || log.length !== 93 + count * 67 + 43) return;
  let lots = 0n,
    tickLots = 0n,
    pos = 93;
  for (let i = 0; i < count; i++, pos += 67) {
    if (log[pos] !== 2 || log.readUInt16LE(pos + 1) !== i) return;
    const filled = uint(log, pos + 51),
      ticks = uint(log, pos + 43);
    if (!filled || !ticks) return;
    lots += filled;
    tickLots += filled * ticks;
  }
  const quote = uint(log, pos + 27);
  if (
    log[pos] !== 6 ||
    log.readUInt16LE(pos + 1) !== count ||
    !log.subarray(pos + 3, pos + 19).equals(packet.subarray(38, 54)) ||
    !lots ||
    lots !== uint(packet, 4) ||
    lots !== uint(log, pos + 19) ||
    uint(log, pos + 35) !== 0n ||
    !quote ||
    quote % tickLots ||
    received % quote ||
    spent % lots
  )
    return;
  const size = spent / lots;
  if (budget / size !== lots) return;
  return {
    lots: String(lots),
    lotAsset: 'input',
    lotAmount: String(size),
    source:
      'https://github.com/Ellipsis-Labs/phoenix-v1/blob/6ae54af5f07f4d0ae8430b08cbe81d10432cd34c/src/program/events.rs',
    evidence: 'Phoenix FillSummary · ' + path,
  };
}

// Program data has no instruction index. Match every invocation of this
// program in execution order and ignore nested programs' data.
function venueEvents(logs: string[], calls: Call[], action: Action) {
  const stack: { program: string; selected: boolean }[] = [],
    records: Buffer[] = [];
  const frames = calls.filter((c) => c.program === action.program);
  let index = 0;
  for (const line of logs) {
    const start = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
    const end = /^Program (\w+) success$/.exec(line);
    if (start) {
      const depth = Number(start[2]);
      let selected = false;
      if (start[1] === action.program) {
        const call = frames[index++];
        if (!call || (call.ix.stackHeight ?? (call.path.includes('.') ? undefined : 1)) !== depth)
          return;
        selected = call.path === action.path;
      }
      if (stack.push({ program: start[1], selected }) !== depth) return;
    } else if (end) {
      if (stack.pop()?.program !== end[1]) return;
    } else if (stack.at(-1)?.selected && line.startsWith('Program data: ')) {
      records.push(Buffer.from(line.slice(14), 'base64'));
    }
  }
  if (!stack.length && index === frames.length) return records;
}

// Manifest Swap and SwapV2 exact-in set an upper budget. Matching may use
// less. Require all venue fills to independently reconstruct both SPL totals.
function manifestFill(
  packet: Buffer,
  accounts: string[],
  records: Buffer[],
  action: Action,
  input: Event,
  output: Event,
  budget: bigint,
): Pick<BookBudget, 'source' | 'evidence'> | undefined {
  const layout = otherLayout(manifest, packet, accounts);
  if (
    !layout ||
    packet[18] !== 1 ||
    uint(packet, 1) !== budget ||
    uint(packet, 9) > BigInt(output.amount)
  )
    return;
  const leg = layout.legs[0][0];
  if (
    leg.pool !== action.poolSwap?.pool ||
    leg.source !== input.source ||
    leg.into !== input.target ||
    leg.out !== output.source ||
    leg.target !== output.target
  )
    return;
  const bid = packet[17] === 0;
  let base = 0n,
    quote = 0n,
    count = 0;
  let sequence: bigint | undefined;
  for (const b of records) {
    if (b.toString('hex', 0, 8) !== '3ae6f2034b7104a9') continue;
    if (
      b.length !== 232 ||
      pubkey(b, 8) !== leg.pool ||
      pubkey(b, 72) !== layout.user ||
      pubkey(b, 104) !== (bid ? output : input).asset.mint ||
      pubkey(b, 136) !== (bid ? input : output).asset.mint ||
      b[216] !== Number(bid) ||
      b[217] > 1 ||
      (sequence !== undefined && uint(b, 208) !== sequence)
    )
      return;
    sequence = uint(b, 208);
    base += uint(b, 184);
    quote += uint(b, 192);
    count++;
  }
  if (
    !count ||
    (bid ? quote : base) !== BigInt(input.amount) ||
    (bid ? base : quote) !== BigInt(output.amount)
  )
    return;
  return {
    source:
      'https://github.com/CKS-Systems/manifest/blob/bf5171cf916b6f941f666e4c659171365f039ded/programs/manifest/src/program/processor/swap.rs',
    evidence:
      'Manifest ' +
      layout.instruction +
      ' · ' +
      action.path +
      ' · ' +
      count +
      ' FillLog · order ' +
      sequence,
  };
}

function archerBid(
  packet: Buffer,
  records: Buffer[],
  action: Action,
  input: Event,
  output: Event,
  budget: bigint,
): Proof | undefined {
  // Legacy packet ends after mode. The current SDK appends builder_fee_ppm.
  if (
    !(packet.length === 19 || (packet.length === 23 && packet.readUInt32LE(19) === 0)) ||
    packet[0] !== 15 ||
    packet[17] !== 0 ||
    packet[18] !== 0 ||
    uint(packet, 1) !== budget
  )
    return;
  const [maker, fill] = records,
    spent = BigInt(input.amount),
    received = BigInt(output.amount);
  if (
    maker.length !== 58 ||
    maker.toString('hex', 0, 8) !== '3c0e4201ccca2aa1' ||
    maker[9] !== 1 ||
    uint(maker, 42) !== 0n ||
    fill.length !== 209 ||
    fill.toString('hex', 0, 8) !== '3bcc728f22e128bd' ||
    fill[72] !== 0 ||
    pubkey(fill, 8) !== action.accounts.user ||
    pubkey(fill, 40) !== action.poolSwap?.pool ||
    pubkey(fill, 73) !== input.asset.mint ||
    pubkey(fill, 105) !== output.asset.mint ||
    uint(fill, 137) !== budget ||
    uint(fill, 145) !== uint(packet, 9) ||
    uint(fill, 153) !== spent ||
    uint(fill, 161) !== received ||
    uint(fill, 201) !== 0n
  )
    return;
  const ticks = uint(maker, 10),
    lots = uint(maker, 26),
    quote = uint(maker, 34);
  if (
    !ticks ||
    !lots ||
    !quote ||
    spent % quote ||
    quote % (lots * ticks) ||
    received % lots ||
    budget / (spent / lots) !== lots
  )
    return;
  return {
    lots: String(lots),
    lotAsset: 'output',
    lotAmount: String(received / lots),
    costPerLot: String(spent / lots),
    source:
      'https://github.com/ballista-tech/archer-sdk/blob/3422d8b4272462d3a02c8560a7c19430729977e9/src/onchain/events.rs',
    evidence: 'Archer MakerFillEvent + SyncFillEvent · ' + action.path,
  };
}

export function verifyLotFills(tx: NormalizedTransaction, raw: any) {
  for (const action of tx.actions) {
    const swap = action.poolSwap;
    if (!swap) continue;
    delete swap.lotFill;
    delete swap.bookBudget;
    const report = swap.jupiterEvent;
    if (
      tx.failed ||
      !report ||
      swap.fees?.length ||
      ![phoenix, archer, manifest].includes(action.program)
    )
      continue;
    const input = tx.events.find((e) => e.id === swap.input),
      output = tx.events.find((e) => e.id === swap.output);
    if (
      !input ||
      !output ||
      input.asset.mint !== report.inputMint ||
      output.asset.mint !== report.outputMint ||
      output.amount !== report.outputAmount ||
      input.kind !== 'transfer' ||
      output.kind !== 'transfer'
    )
      continue;
    const budget = BigInt(report.inputAmount),
      spent = BigInt(input.amount),
      received = BigInt(output.amount);
    if (spent <= 0n || received <= 0n || spent >= budget) continue;
    const [top, at] = action.path.split('.').map(Number);
    const inner = raw.meta.innerInstructions?.find((g: any) => g.index === top)?.instructions;
    const ix = inner?.[at];
    if (!ix?.data || !ix.stackHeight || !action.innerEnd) continue;
    const msg = raw.transaction.message,
      loaded = raw.meta.loadedAddresses;
    const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
    if (typeof msg.accountKeys[0] === 'string')
      keys.push(...(loaded?.writable ?? []), ...(loaded?.readonly ?? []));
    const key = (k: number | string): string => (typeof k === 'number' ? keys[k] : k);
    const program = (x: any) => key(x.programId ?? x.programIdIndex);
    if (program(ix) !== action.program) continue;
    const data = bs58.decodeUnsafe(ix.data);
    if (!data) continue;
    const packet = Buffer.from(data);
    const ordered: Call[] = [];
    const add = (child: any, path: string) =>
      ordered.push({
        path,
        ix: child,
        program: program(child),
        accounts: (child.accounts ?? []).map(key),
      });
    msg.instructions.forEach((child: any, i: number) => {
      add(child, String(i));
      raw.meta.innerInstructions
        ?.find((g: any) => g.index === i)
        ?.instructions.forEach((nested: any, j: number) => add(nested, i + '.' + j));
    });
    const amounts = {
      budget: report.inputAmount,
      spent: input.amount,
      remainder: String(budget - spent),
    };
    if (action.program === manifest && report.variant === 'Manifest') {
      const records = venueEvents(raw.meta.logMessages ?? [], ordered, action);
      const fill =
        records &&
        manifestFill(packet, (ix.accounts ?? []).map(key), records, action, input, output, budget);
      if (fill) swap.bookBudget = { ...fill, ...amounts };
      continue;
    }
    const funding = funded(tx, action, input, report.inputAmount, ordered);
    if (!funding) continue;
    let proof: Proof | undefined;
    if (action.program === phoenix && report.variant === 'Phoenix') {
      const logs = inner.slice(at + 1, action.innerEnd).filter((x: any) => program(x) === phoenix);
      const log = logs[0];
      if (
        logs.length !== 1 ||
        !log.data ||
        log.stackHeight !== ix.stackHeight + 1 ||
        log.accounts?.length !== 1 ||
        !ix.accounts?.[1] ||
        key(log.accounts[0]) !== key(ix.accounts[1])
      )
        continue;
      const bytes = bs58.decodeUnsafe(log.data);
      if (!bytes) continue;
      proof = phoenixAsk(
        packet,
        Buffer.from(bytes),
        top + '.' + inner.indexOf(log),
        tx.slot,
        action,
        spent,
        received,
        budget,
      );
    } else if (action.program === archer && report.variant === 'Archer') {
      const records = venueEvents(raw.meta.logMessages ?? [], ordered, action);
      if (records?.length === 2) proof = archerBid(packet, records, action, input, output, budget);
    }
    if (proof) {
      if (typeof funding === 'string') proof.evidence += ' · ' + funding;
      swap.lotFill = { ...proof, ...amounts };
    }
  }
}

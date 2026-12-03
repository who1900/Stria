import bs58 from 'bs58';
import { JUPITER } from './pool-routers.js';
import type { Action, Event, NormalizedTransaction } from './types.js';

/** All quantities are atomic. The remainder was not spent by this leg. */
export interface LotFill {
  budget: string;
  spent: string;
  remainder: string;
  lots: string;
  lotAsset: 'input' | 'output';
  lotAmount: string;
  costPerLot?: string;
  source: string;
  evidence: string;
}

const phoenix = 'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY';
const archer = 'Archer8kgiavM61GyusMzaaS2ft5sALtNsD1HxkUPMhy';
const pubkey = (b: Buffer, i: number) => bs58.encode(b.subarray(i, i + 32));
const uint = (b: Buffer, i: number) => b.readBigUInt64LE(i);
type Proof = Omit<LotFill, 'budget' | 'spent' | 'remainder'>;

// A small difference alone proves nothing. Require the input token account to
// reconcile, and a full-size Jupiter step funded by the route or its previous hop.
function funded(tx: NormalizedTransaction, action: Action, input: Event, budget: string) {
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
  if (!i) return step.input_index === '0' && router.args.in_amount === budget;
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

// Program data has no instruction index. Only bind a unique completed Archer
// call, ignoring all nested programs' logs, even if their event tags match.
function archerEvents(logs: string[], depth: number) {
  const stack: string[] = [],
    records: Buffer[] = [];
  let seen = false;
  for (const line of logs) {
    const start = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
    const end = /^Program (\w+) success$/.exec(line);
    if (start) {
      if (stack.push(start[1]) !== Number(start[2])) return;
      if (start[1] === archer) {
        if (seen || stack.length !== depth) return;
        seen = true;
      }
    } else if (end) {
      if (stack.pop() !== end[1]) return;
    } else if (stack.at(-1) === archer && line.startsWith('Program data: ')) {
      records.push(Buffer.from(line.slice(14), 'base64'));
    }
  }
  if (!stack.length && records.length === 2) return records;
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
    const report = swap.jupiterEvent;
    if (tx.failed || !report || swap.fees?.length || ![phoenix, archer].includes(action.program))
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
    if (
      spent <= 0n ||
      received <= 0n ||
      spent >= budget ||
      !funded(tx, action, input, report.inputAmount)
    )
      continue;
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
      const all = [
        ...msg.instructions,
        ...raw.meta.innerInstructions.flatMap((g: any) => g.instructions),
      ];
      if (all.filter((x) => program(x) === archer).length !== 1) continue;
      const records = archerEvents(raw.meta.logMessages ?? [], ix.stackHeight);
      if (records) proof = archerBid(packet, records, action, input, output, budget);
    }
    if (proof)
      swap.lotFill = {
        ...proof,
        budget: report.inputAmount,
        spent: input.amount,
        remainder: String(budget - spent),
      };
  }
}

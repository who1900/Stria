import bs58 from 'bs58';
import { manifest, otherLayout } from './other-markets.js';
import { JUPITER } from './pool-routers.js';
import { TOKEN, TOKEN22, type Action, type Event, type NormalizedTransaction } from './types.js';
import { orderedCalls, invocationRecords, type Call } from './invocation-records.js';
import schema from './jupiter-schema.json' with { type: 'json' };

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
  // A ledger can have been set in a separate transaction. Its delta cannot
  // be reconstructed here. A Phoenix bid still encodes its exact quote cap.
  if (start < 0) return source === input.source ? 'external' : undefined;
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

function parentCredit(tx: NormalizedTransaction, path: string, input: Event) {
  const parent = tx.actions.find((a) => a.path === path)?.poolSwap;
  const credit = tx.events.find((e) => e.id === parent?.output);
  if (
    credit?.kind === 'transfer' &&
    !credit.warning &&
    credit.target === input.source &&
    credit.asset.id === input.asset.id &&
    credit.ordinal < input.ordinal &&
    parent?.jupiterEvent?.outputAmount === credit.amount &&
    parent.jupiterEvent.outputMint === input.asset.mint
  )
    return credit;
}

// Jupiter can charge the input or the output. Deduct only a direct transfer
// from the same source to the route's fee account for the exact declared rate.
// V2 passes this account first in remaining_accounts. The CPI can occur last.
function routeBudget(tx: NormalizedTransaction, router: Action, input: Event, ordered: Call[]) {
  if (!/^\d+$/.test(String(router.args.in_amount))) return;
  const amount = BigInt(String(router.args.in_amount)),
    gross = { amount, evidence: '' };
  const bps = router.args.platform_fee_bps;
  if (!/^\d+$/.test(String(bps))) return;
  if (!Number(bps)) return gross;
  const spec = schema.instructions.find((s) => s.name === router.instruction);
  const i = ordered.findIndex((c) => c.path === router.path && c.program === JUPITER);
  if (!spec || i < 0) return;
  const call = ordered[i],
    depth = call.path.includes('.') ? call.ix.stackHeight : 1;
  const feeIndex = spec.accounts.findIndex((a) => a.name === 'platform_fee_account');
  const target = call.accounts[feeIndex < 0 ? spec.accounts.length : feeIndex];
  if (!depth || !target || target === input.source) return;
  const direct = new Set<string>();
  for (
    let j = i + 1;
    j < ordered.length && ordered[j].path.includes('.') && ordered[j].ix.stackHeight > depth;
    j++
  ) {
    const c = ordered[j];
    if (c.ix.stackHeight === depth + 1 && c.program === input.program) direct.add(c.path);
  }
  const fees = tx.events.filter(
    (e) =>
      direct.has(e.path) &&
      e.kind === 'transfer' &&
      e.program === input.program &&
      e.source === input.source &&
      e.asset.id === input.asset.id,
  );
  if (!fees.length) return gross;
  const fee = fees[0],
    expected = (amount * BigInt(String(bps))) / 10000n;
  if (
    fees.length !== 1 ||
    fee.warning ||
    fee.target !== target ||
    expected <= 0n ||
    expected >= amount ||
    fee.amount !== String(expected)
  )
    return;
  return { amount: amount - expected, evidence: ' · input fee ' + bps + ' bps at ' + fee.path };
}

// A split allocates integer shares, leaving the rounding residue to the last
// branch. Cross-check every reported allocation on this same input account.
function splitFunding(
  tx: NormalizedTransaction,
  router: Action,
  paths: string[],
  input: Event,
  index: string,
  ordered: Call[],
) {
  const plan = router.args.route_plan;
  if (!Array.isArray(plan)) return false;
  const steps = plan.map((s, i) => ({ s, path: paths[i], i }));
  const peers = steps.filter(({ s }) => s.input_index === index);
  const parents = steps.filter(({ s }) => s.output_index === index);
  if (peers.length < 2) return false;
  let total: bigint,
    after = -1,
    evidence = '';
  if (index === '0') {
    const budget = routeBudget(tx, router, input, ordered);
    if (parents.length || !budget) return false;
    total = budget.amount;
    evidence = budget.evidence;
  } else {
    if (parents.length !== 1 || parents[0].i >= peers[0].i) return false;
    const credit = parentCredit(tx, parents[0].path, input);
    if (!credit) return false;
    total = BigInt(credit.amount);
    after = credit.ordinal;
  }
  const scale = peers[0].s.bps === undefined ? 100n : 10000n;
  let weights = 0n,
    allocated = 0n;
  for (const [i, { s, path }] of peers.entries()) {
    const share = scale === 100n ? s.percent : s.bps;
    if (!/^\d+$/.test(share) || BigInt(share) <= 0n) return false;
    weights += BigInt(share);
    const part = i === peers.length - 1 ? total - allocated : (total * BigInt(share)) / scale;
    allocated += part;
    const leg = tx.actions.find((a) => a.path === path)?.poolSwap;
    const debit = tx.events.find((e) => e.id === leg?.input);
    if (
      !debit ||
      debit.kind !== 'transfer' ||
      debit.ordinal <= after ||
      debit.source !== input.source ||
      debit.asset.id !== input.asset.id ||
      BigInt(debit.amount) > part ||
      leg?.jupiterEvent?.inputAmount !== String(part) ||
      leg.jupiterEvent.inputMint !== input.asset.mint
    )
      return false;
    after = debit.ordinal;
  }
  return weights === scale && 'Jupiter split · ' + router.path + evidence;
}

// Require the input account to reconcile and the budget to match the route.
function funded(
  tx: NormalizedTransaction,
  action: Action,
  input: Event,
  budget: string,
  ordered: Call[],
  exactQuoteCap: boolean,
) {
  const balance = tx.balances.find(
    (b) => b.account === input.source && b.asset.id === input.asset.id,
  );
  if (!balance) return false;
  let amount = BigInt(balance.pre);
  for (const e of tx.events) {
    if (e.asset.id !== input.asset.id || (e.source !== input.source && e.target !== input.source))
      continue;
    if (e.warning || (e === input && amount < BigInt(budget))) return false;
    if (!['transfer', 'wrap', 'unwrap'].includes(e.kind)) return false;
    if (e.kind !== 'wrap' && e.source === input.source) amount -= BigInt(e.amount);
    if (e.kind !== 'unwrap' && e.target === input.source) amount += BigInt(e.amount);
    if (amount < 0n) return false;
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
  if (calls.length !== plan.length) return false;
  if (!(step?.percent === '100' || step?.bps === '10000'))
    return step && splitFunding(tx, router, calls, input, step.input_index, ordered);
  if (!i) {
    if (step.input_index !== '0') return false;
    if (router.args.in_amount !== undefined) {
      const cap = routeBudget(tx, router, input, ordered);
      return (
        cap &&
        String(cap.amount) === budget &&
        (cap.evidence ? 'Jupiter ' + router.path + cap.evidence : true)
      );
    }
    const ledger = ledgerBudget(tx, ordered, router, input);
    if (ledger === 'external')
      return (
        exactQuoteCap && 'Phoenix quote cap matches Jupiter · earlier ledger snapshot unavailable'
      );
    return ledger?.amount === budget && ledger.evidence;
  }
  if (plan[i - 1].output_index !== step.input_index) return false;
  return parentCredit(tx, calls[i - 1], input)?.amount === budget;
}

// Phoenix Swap / ImmediateOrCancel, no limit price or deposited funds.
// Derive lot size from SPL settlement and the venue's own filled lot count.
function phoenixFill(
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
    ![0x010200, 0x000200].includes(packet.readUInt32LE(0)) ||
    uint(packet, packet[2] === 0 ? 4 : 12) !== 0n ||
    packet[36] > 2 ||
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
  const bid = packet[2] === 0;
  let lots = 0n,
    lastTick = 0n,
    tickLots = 0n,
    pos = 93;
  for (let i = 0; i < count; i++, pos += 67) {
    if (log[pos] !== 2 || log.readUInt16LE(pos + 1) !== i) return;
    const filled = uint(log, pos + 51),
      ticks = uint(log, pos + 43);
    if (
      !filled ||
      !ticks ||
      (i > 0 && (bid ? ticks < lastTick : ticks > lastTick)) ||
      pubkey(log, pos + 3) === action.accounts.user
    )
      return;
    lastTick = ticks;
    lots += filled;
    tickLots += filled * ticks;
  }
  const quote = uint(log, pos + 27);
  if (
    log[pos] !== 6 ||
    log.readUInt16LE(pos + 1) !== count ||
    !log.subarray(pos + 3, pos + 19).equals(packet.subarray(38, 54)) ||
    !lots ||
    lots < uint(packet, 20) ||
    quote < uint(packet, 28) ||
    lots !== uint(log, pos + 19) ||
    uint(log, pos + 35) !== 0n ||
    !quote ||
    quote % tickLots ||
    (bid ? spent : received) % quote ||
    (bid ? received : spent) % lots
  )
    return;
  const size = (bid ? received : spent) / lots;
  if (bid) {
    if (
      uint(packet, 12) * (spent / quote) !== budget ||
      budget - spent >= lastTick * (spent / tickLots)
    )
      return;
  } else if (uint(packet, 4) !== lots || budget / size !== lots) return;
  return {
    lots: String(lots),
    lotAsset: bid ? 'output' : 'input',
    lotAmount: String(size),
    ...(bid && tickLots === lastTick * lots ? { costPerLot: String(spent / lots) } : {}),
    source:
      'https://github.com/Ellipsis-Labs/phoenix-v1/blob/6ae54af5f07f4d0ae8430b08cbe81d10432cd34c/src/program/events.rs',
    evidence:
      'Phoenix FillSummary · ' +
      path +
      ' · ' +
      (bid ? 'bid' : 'ask') +
      ' · ' +
      count +
      ' fill' +
      (count === 1 ? '' : 's'),
  };
}

function venueEvents(logs: string[], calls: Call[], action: Pick<Call, 'program' | 'path'>) {
  return invocationRecords(logs, calls, action)?.data.map((line) => Buffer.from(line, 'base64'));
}

function manifestTotals(
  records: Buffer[],
  pool: string,
  user: string,
  bid: boolean,
  input: Event,
  output: Event,
) {
  let allSelf = true;
  let base = 0n,
    quote = 0n,
    count = 0;
  let sequence: bigint | undefined;
  for (const b of records) {
    if (b.toString('hex', 0, 8) !== '3ae6f2034b7104a9') continue;
    if (
      b.length !== 232 ||
      pubkey(b, 8) !== pool ||
      pubkey(b, 72) !== user ||
      pubkey(b, 104) !== (bid ? output : input).asset.mint ||
      pubkey(b, 136) !== (bid ? input : output).asset.mint ||
      b[216] !== Number(bid) ||
      b[217] > 1 ||
      (sequence !== undefined && uint(b, 208) !== sequence)
    )
      return;
    allSelf &&= pubkey(b, 40) === user;
    sequence = uint(b, 208);
    base += uint(b, 184);
    quote += uint(b, 192);
    count++;
  }
  if (count) return { base, quote, count, sequence, allSelf };
}

// A self-match can release inventory from the trader's own standing order.
// With zero actual debit there is no causal edge to the previous route leg.
const selfPrefix = 'Manifest self-match at ';
function explainSelfMatches(tx: NormalizedTransaction, logs: string[], calls: Call[]) {
  for (const [i, call] of calls.entries()) {
    if (call.program !== manifest || !call.ix.data) continue;
    const bytes = bs58.decodeUnsafe(call.ix.data);
    if (!bytes) continue;
    const layout = otherLayout(manifest, bytes, call.accounts);
    if (!layout) continue;
    const leg = layout.legs[0][0],
      depth = call.path.includes('.') ? call.ix.stackHeight : 1;
    if (!depth) continue;
    const movements: Event[] = [];
    for (let j = i + 1; j < calls.length && calls[j].ix.stackHeight > depth; j++) {
      const child = calls[j];
      if (child.ix.stackHeight === depth + 1 && [TOKEN, TOKEN22].includes(child.program))
        movements.push(
          ...tx.events.filter(
            (e) => e.path === child.path && e.kind === 'transfer' && e.program === child.program,
          ),
        );
    }
    const [input, output] = movements;
    if (
      movements.length !== 2 ||
      input.source !== leg.source ||
      input.target !== leg.into ||
      output.source !== leg.out ||
      output.target !== leg.target ||
      input.amount !== '0' ||
      BigInt(output.amount) <= 0n
    )
      continue;
    const records = venueEvents(logs, calls, call),
      bid = bytes[17] === 0;
    const totals = records && manifestTotals(records, leg.pool, layout.user, bid, input, output);
    if (
      !totals?.allSelf ||
      totals.base <= 0n ||
      totals.quote <= 0n ||
      (bid ? totals.base : totals.quote) !== BigInt(output.amount)
    )
      continue;
    tx.warnings.push(
      selfPrefix +
        call.path +
        ' · The fill records identify the same maker and taker. The token debit at ' +
        input.path +
        ' was zero. The payout at ' +
        output.path +
        ' cannot be attributed to the preceding swap.',
    );
  }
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
  const totals = manifestTotals(records, leg.pool, layout.user, bid, input, output);
  if (!totals || totals.allSelf) return;
  const { count, base, quote, sequence } = totals;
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
  const fill = records.at(-1),
    spent = BigInt(input.amount),
    received = BigInt(output.amount);
  if (
    !fill ||
    records.length < 2 ||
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
  // A single taker may cross several makers and price levels. Each fill must
  // agree on the order sequence and quote lots per tick per base lot.
  let lots = 0n,
    quote = 0n,
    lastTick = 0n,
    rate = 0n;
  for (const maker of records.slice(0, -1)) {
    if (
      maker.length !== 58 ||
      maker.toString('hex', 0, 8) !== '3c0e4201ccca2aa1' ||
      maker[9] !== 1 ||
      uint(maker, 42) !== 0n ||
      uint(maker, 50) !== uint(records[0], 50)
    )
      return;
    const tick = uint(maker, 10),
      base = uint(maker, 26),
      cost = uint(maker, 34);
    if (!tick || tick < lastTick || !base || !cost || cost % (base * tick)) return;
    rate ||= cost / (base * tick);
    if (cost !== base * tick * rate) return;
    lastTick = tick;
    lots += base;
    quote += cost;
  }
  if (spent % quote || received % lots || budget - spent >= (spent / quote) * rate * lastTick)
    return;
  return {
    lots: String(lots),
    lotAsset: 'output',
    lotAmount: String(received / lots),
    ...(quote === lots * lastTick * rate ? { costPerLot: String(spent / lots) } : {}),
    source:
      'https://github.com/ballista-tech/archer-sdk/blob/3422d8b4272462d3a02c8560a7c19430729977e9/src/onchain/events.rs',
    evidence:
      'Archer MakerFillEvent × ' + (records.length - 1) + ' + SyncFillEvent · ' + action.path,
  };
}

export function verifyLotFills(tx: NormalizedTransaction, raw: any) {
  tx.warnings = tx.warnings.filter((w) => !w.startsWith(selfPrefix));
  let calls: Call[] | undefined;
  if (!tx.failed && tx.events.some((e) => e.kind === 'transfer' && e.amount === '0')) {
    calls = orderedCalls(raw);
    explainSelfMatches(tx, raw.meta.logMessages ?? [], calls);
  }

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
    const ordered = (calls ??= orderedCalls(raw));
    const index = ordered.findIndex((c) => c.path === action.path && c.program === action.program);
    const call = ordered[index];
    if (!call?.ix.data || !call.ix.stackHeight || !action.innerEnd) continue;
    const data = bs58.decodeUnsafe(call.ix.data);
    if (!data) continue;
    const packet = Buffer.from(data);
    const amounts = {
      budget: report.inputAmount,
      spent: input.amount,
      remainder: String(budget - spent),
    };
    if (action.program === manifest && report.variant === 'Manifest') {
      const records = venueEvents(raw.meta.logMessages ?? [], ordered, action);
      const fill =
        records && manifestFill(packet, call.accounts, records, action, input, output, budget);
      if (fill) swap.bookBudget = { ...fill, ...amounts };
      continue;
    }
    let proof: Proof | undefined;
    if (action.program === phoenix && report.variant === 'Phoenix') {
      const at = Number(action.path.split('.')[1]);
      const logs = ordered
        .slice(index + 1, index + action.innerEnd - at)
        .filter((c) => c.program === phoenix);
      const log = logs[0];
      if (
        logs.length !== 1 ||
        !log.ix.data ||
        log.ix.stackHeight !== call.ix.stackHeight + 1 ||
        log.accounts.length !== 1 ||
        !call.accounts[1] ||
        log.accounts[0] !== call.accounts[1]
      )
        continue;
      const bytes = bs58.decodeUnsafe(log.ix.data);
      if (!bytes) continue;
      proof = phoenixFill(
        packet,
        Buffer.from(bytes),
        log.path,
        tx.slot,
        action,
        spent,
        received,
        budget,
      );
    } else if (action.program === archer && report.variant === 'Archer') {
      const records = venueEvents(raw.meta.logMessages ?? [], ordered, action);
      if (records) proof = archerBid(packet, records, action, input, output, budget);
    }
    if (proof) {
      const funding = funded(
        tx,
        action,
        input,
        report.inputAmount,
        ordered,
        action.program === phoenix && proof.lotAsset === 'output',
      );
      if (!funding) continue;
      if (typeof funding === 'string') proof.evidence += ' · ' + funding;
      swap.lotFill = { ...proof, ...amounts };
    }
  }
}

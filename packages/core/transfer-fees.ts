import { instructionKey } from './types.js';
import {
  TOKEN22,
  type Event,
  type NormalizedTransaction,
  type TransferFeeSchedule,
  type Snapshot,
} from './types.js';
const maxU64 = 18446744073709551615n;
function canonicalRate(rate: TransferFeeSchedule['older']) {
  if (
    !rate ||
    !Number.isSafeInteger(rate.epoch) ||
    rate.epoch < 0 ||
    !Number.isInteger(rate.transferFeeBasisPoints) ||
    rate.transferFeeBasisPoints < 0 ||
    rate.transferFeeBasisPoints > 10000
  )
    return;
  const value = rate.maximumFee;
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return;
  const maximumFee = String(value);
  if (!/^\d{1,20}$/.test(maximumFee) || BigInt(maximumFee) > maxU64) return;
  return { ...rate, maximumFee };
}
function canonical(schedule: TransferFeeSchedule) {
  const older = canonicalRate(schedule.older),
    newer = canonicalRate(schedule.newer);
  if (
    schedule.owner !== TOKEN22 ||
    !Number.isSafeInteger(schedule.slot) ||
    !older ||
    !newer ||
    older.epoch > newer.epoch
  )
    return;
  return { ...schedule, older, newer };
}
// Mainnet has no warmup and 432,000 slots per epoch. The mint retains two
// schedules. Neither establishes a rate before the older activation epoch.
export function transferFee(amount: bigint, slot: number, schedule: TransferFeeSchedule) {
  const valid = canonical(schedule);
  if (
    !valid ||
    valid.slot < slot ||
    !Number.isSafeInteger(slot) ||
    slot < 0 ||
    amount < 0n ||
    amount > maxU64
  )
    return;
  const epoch = Math.floor(slot / 432000);
  if (epoch < valid.older.epoch) return;
  const rate = epoch >= valid.newer.epoch ? valid.newer : valid.older;
  const bps = rate.transferFeeBasisPoints,
    cap = BigInt(rate.maximumFee);
  const fee = (amount * BigInt(bps) + 9999n) / 10000n;
  return { amount: fee > cap ? cap : fee, epoch, bps, cap, activeSince: rate.epoch };
}
export function feeCandidates(tx: NormalizedTransaction) {
  if (tx.failed) return [];
  const accounts = new Set(
    tx.warnings.filter((w) => w.startsWith('Unexplained ')).map((w) => w.split(' on ').at(-1)),
  );
  if (!accounts.size) return [];
  return [
    ...new Set(
      tx.events
        .filter((e) => e.kind === 'transfer' && e.program === TOKEN22 && accounts.has(e.target))
        .map((e) => e.asset.mint),
    ),
  ];
}
// Calculate independently of the observed delta. Commit only if the entire mint
// reconciles. Withheld units are locked, not spendable by the receiving wallet.
export function splitWithheld(
  tx: NormalizedTransaction,
  schedules: Record<string, TransferFeeSchedule>,
) {
  let changed = false;
  for (const mint of feeCandidates(tx)) {
    const schedule = schedules[mint] && canonical(schedules[mint]);
    if (!schedule) continue;
    const events = tx.events.filter((e) => e.asset.mint === mint);
    const explicit = new Set(
      events
        .filter((e) => e.kind === 'fee' && e.target.startsWith('withheld:'))
        .map(instructionKey),
    );
    const net = new Map<string, bigint>();
    const changes: { transfer: Event; fee: Event }[] = [];
    for (const e of events) {
      net.set(e.source, (net.get(e.source) ?? 0n) - BigInt(e.amount));
      net.set(e.target, (net.get(e.target) ?? 0n) + BigInt(e.amount));
      if (
        e.kind !== 'transfer' ||
        e.program !== TOKEN22 ||
        explicit.has(instructionKey(e)) ||
        e.source === e.target
      )
        continue;
      const rate = transferFee(BigInt(e.amount), tx.slot, schedule);
      if (!rate?.amount) continue;
      const fee: Event = {
        ...e,
        id: e.id + ':withheld',
        kind: 'fee',
        target: 'withheld:' + e.target,
        targetOwner: undefined,
        amount: String(rate.amount),
        evidence:
          e.evidence +
          ' · Token-2022 transfer fee · ' +
          rate.bps +
          ' bps, cap ' +
          rate.cap +
          ' raw units, epoch ' +
          rate.epoch +
          ' (active since ' +
          rate.activeSince +
          '), mint observed at slot ' +
          schedule.slot,
      };
      changes.push({ transfer: e, fee });
      net.set(e.target, net.get(e.target)! - rate.amount);
    }
    const balances = tx.balances.filter((b) => b.asset.mint === mint);
    if (
      !changes.length ||
      changes.some(({ transfer }) => !balances.some((b) => b.account === transfer.target)) ||
      balances.some((b) => BigInt(b.post) - BigInt(b.pre) !== (net.get(b.account) ?? 0n))
    )
      continue;
    for (const { transfer, fee } of changes) {
      transfer.amount = String(BigInt(transfer.amount) - BigInt(fee.amount));
      tx.events.splice(tx.events.indexOf(transfer) + 1, 0, fee);
      for (const a of tx.actions) {
        if (a.id === fee.actionId && !a.eventIds.includes(fee.id)) a.eventIds.push(fee.id);
        if (
          a.poolSwap &&
          [a.poolSwap.input, a.poolSwap.output, ...(a.poolSwap.fees ?? [])].includes(transfer.id)
        )
          a.poolSwap.fees = [...new Set([...(a.poolSwap.fees ?? []), fee.id])];
      }
    }
    (tx.transferFeeSchedules ??= {})[mint] = schedule;
    changed = true;
  }
  return changed;
}
// Only migrate a selection within the original gross debit. Invalid imports still fail.
export function alignWithheldOrigin(
  s: Pick<Snapshot, 'rootEventId' | 'rootAmount'>,
  transactions: NormalizedTransaction[],
) {
  if (!s.rootEventId) return;
  for (const tx of transactions) {
    if (!tx.transferFeeSchedules) continue;
    const root = tx.events.find((e) => e.id === s.rootEventId);
    if (!root || BigInt(s.rootAmount) <= BigInt(root.amount)) continue;
    const fee = tx.events.find(
      (e) => e.id === root.id + ':withheld' && e.target === 'withheld:' + root.target,
    );
    if (!fee || BigInt(s.rootAmount) > BigInt(root.amount) + BigInt(fee.amount)) continue;
    tx.warnings.push(
      'Trace origin adjusted for Token-2022 withholding at instruction ' +
        root.path +
        ' (' +
        s.rootAmount +
        ' → ' +
        root.amount +
        ' raw units).',
    );
    s.rootAmount = root.amount;
    if (root.amount === '0') s.rootEventId = null;
    return;
  }
}

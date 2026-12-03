import { linkedReceipts, marketRoutes } from './market-route.js';
import { reviewRoute } from './market-review.js';
import { JUPITER } from './pool-routers.js';
import {
  assetKey,
  short,
  ordered,
  SOL,
  WSOL,
  type Asset,
  type HistoryInterval,
  type Snapshot,
  type TraceResult,
} from './types.js';
type Lot = { amount: bigint; tracked: bigint };
type Cause = string | HistoryInterval;
type State = { account: string; asset: Asset; lots: Lot[]; reason?: Cause };
const sum = (s: State, key: 'amount' | 'tracked') => s.lots.reduce((n, l) => n + l[key], 0n);
export function calculate(
  snapshot: Pick<
    Snapshot,
    'transactions' | 'rootEventId' | 'rootAmount' | 'model' | 'coverage' | 'days'
  >,
  untilEvent?: string,
  permittedTransfers?: ReadonlySet<string>,
): TraceResult {
  const result: TraceResult = { allocations: {}, balances: [], warnings: [] },
    states = new Map<string, State>();
  const root = snapshot.transactions
    .flatMap((t) => t.events)
    .find((e) => e.id === snapshot.rootEventId);
  if (!root) return result;
  if (root.kind === 'transfer' && root.source === root.target) {
    result.warnings.push('A transfer to the same account moves no funds. Select another movement.');
    return result;
  }
  const seed = BigInt(snapshot.rootAmount);
  if (seed <= 0n || seed > BigInt(root.amount))
    throw new Error('Root amount must be positive and no greater than the selected event');
  const get = (account: string, asset: Asset) => {
    const k = assetKey(account, asset);
    let s = states.get(k);
    if (!s) {
      s = { account, asset, lots: [] };
      states.set(k, s);
    }
    return s;
  };
  const add = (s: State, n: bigint, t: bigint) => {
    if (n < 0n || t < 0n || t > n) throw new Error('Invalid allocation');
    if (n) s.lots.push({ amount: n, tracked: t });
  };
  const take = (s: State, n: bigint): bigint => {
    const total = sum(s, 'amount');
    if (total < n) {
      s.reason ??= 'The loaded balance could not fund a recorded debit.';
      add(s, n - total, 0n);
    }
    if (snapshot.model === 'HAIRCUT') {
      const balance = sum(s, 'amount'),
        tracked = sum(s, 'tracked'),
        out = balance ? (tracked * n) / balance : 0n;
      s.lots = balance === n ? [] : [{ amount: balance - n, tracked: tracked - out }];
      return out;
    }
    let left = n,
      tracked = 0n;
    while (left > 0n) {
      const i = snapshot.model === 'FIFO' ? 0 : s.lots.length - 1,
        l = s.lots[i];
      if (!l) throw new Error('Allocation underflow');
      const used = left < l.amount ? left : l.amount,
        t = (l.tracked * used) / l.amount;
      l.amount -= used;
      l.tracked -= t;
      left -= used;
      tracked += t;
      if (!l.amount) s.lots.splice(i, 1);
    }
    return tracked;
  };
  let started = false,
    stop = false;
  const sorted = ordered(snapshot.transactions);
  const slotCounts = new Map<number, number>();
  for (const tx of sorted) slotCounts.set(tx.slot, (slotCounts.get(tx.slot) ?? 0) + 1);
  const ambiguousSlots = new Set(
    sorted.filter((t) => t.index === null && slotCounts.get(t.slot)! > 1).map((t) => t.slot),
  );
  for (const tx of sorted) {
    if (tx.slot < root.slot) continue;
    if (
      tx.slot === root.slot &&
      tx.index !== null &&
      root.transactionIndex !== null &&
      tx.index < root.transactionIndex
    )
      continue;
    // WSOL backing is already counted as tokens. Only the native reserve is a SOL lot.
    const balances = tx.balances.map((b) => {
      if (b.asset.mint !== 'SOL') return b;
      const w = tx.balances.find((w) => w.account === b.account && w.asset.mint === WSOL);
      return w
        ? {
            ...b,
            pre: (BigInt(b.pre) - BigInt(w.pre)).toString(),
            post: (BigInt(b.post) - BigInt(w.post)).toString(),
          }
        : b;
    });
    for (const b of balances) {
      const existed = states.has(assetKey(b.account, b.asset)),
        s = get(b.account, b.asset);
      const previouslyTracked = sum(s, 'tracked') > 0n;
      if (!existed) add(s, BigInt(b.pre), 0n);
      else if (sum(s, 'amount') !== BigInt(b.pre)) {
        if (sum(s, 'tracked') > 0n) {
          s.reason ??= 'The next recorded opening balance differs from the preceding balance.';
          result.warnings.push(
            `History gap before ${tx.signature.slice(0, 8)} for ${b.account.slice(0, 8)}`,
          );
        }
        const tracked = sum(s, 'tracked'),
          n = BigInt(b.pre);
        if (tracked > n)
          (result.unlocated ??= []).push({
            account: b.account,
            asset: b.asset,
            amount: (tracked - n).toString(),
            signature: tx.signature,
          });
        s.lots = [];
        add(s, n, tracked < n ? tracked : n);
      }
      if (ambiguousSlots.has(tx.slot))
        s.reason ??= 'Transactions in the same slot have no confirmed execution order.';
      if (tx.warnings.some((w) => w.startsWith('Unexplained ') && w.endsWith(' on ' + b.account)))
        s.reason ??= 'The account has an unexplained balance change.';
      if (
        started &&
        previouslyTracked &&
        tx.signature !== root.signature &&
        !snapshot.coverage.some(
          (c) =>
            c.status === 'complete' &&
            (c.address === b.account || c.address === b.owner) &&
            c.fromSlot <= root.slot &&
            c.toSlot >= tx.slot &&
            !c.cursor &&
            (c.fromTime === undefined || (root.time !== null && root.time >= c.fromTime)) &&
            (c.scope === 'slot-interval' ||
              (c.scope === 'research-window' && c.toTime === undefined) ||
              (tx.time !== null &&
                tx.time <=
                  (c.toTime ?? (root.time === null ? -1 : root.time + snapshot.days * 86400)))),
        )
      )
        // A balance discrepancy can be investigated by loading the missing interval.
        // Replaying complete history will expose any discrepancy that still remains.
        if (typeof s.reason !== 'object')
          s.reason = { address: b.owner ?? b.account, fromSlot: root.slot, toSlot: tx.slot };
    }
    // Build settlement boundaries lazily. Many router instructions have
    // no legacy swap (split fills, same-mint round trips or nested CPIs).
    // Only model a new conversion for one debit and later, linked credits
    // of one mint to the same trader. Never treat a shared signer as trader.
    let routes: ReturnType<typeof marketRoutes> | undefined;
    const modeled = new Map<string, (typeof tx.actions)[number]>();
    const issues = new Map<string, string>();
    const unresolved = new Map<string, string>();
    const boundaries = new Set<string>();
    const hasRouter = tx.actions.some((a) => a.program === JUPITER);
    function inspectDebit(id: string) {
      for (const route of (routes ??= marketRoutes(tx))) {
        const router = route.router;
        if (router?.program !== JUPITER || !route.inputs.some((e) => e.id === id)) continue;
        const review = reviewRoute(tx, route);
        const owner = router.accounts.userTransferAuthority,
          input = route.inputs[0],
          outputs = linkedReceipts(route);
        const reason = !review.matched
          ? review.title + '. ' + (review.details[0] ?? '')
          : route.legs.some((l) =>
                l.onward.some(
                  (h) => h.mixed && (h.nextActionId || outputs.some((o) => o.id === h.event.id)),
                ),
              )
            ? 'Intermediate funds mixed. The share attributed across the route is modeled.'
            : '';
        boundaries.add(id);
        if (
          router.swap &&
          review.pathComplete &&
          router.swap.output.every((key) => outputs.some((o) => o.id === key))
        ) {
          issues.set(router.id, reason);
          continue;
        }
        const eligible =
          review.matched &&
          owner &&
          owner !== router.accounts.programAuthority &&
          route.inputs.length === 1 &&
          input.kind === 'transfer' &&
          input.sourceOwner === owner &&
          outputs.length &&
          outputs.every(
            (o) =>
              o.kind === 'transfer' &&
              o.ordinal > input.ordinal &&
              o.targetOwner === owner &&
              o.asset.id === outputs[0].asset.id,
          );
        if (!eligible) {
          const warning =
            'Automatic attribution stops at this Jupiter conversion. Inspect the receipt and follow it separately. ' +
            reason;
          if (!result.warnings.includes(warning)) result.warnings.push(warning);
          for (const key of [...route.receipts.map((o) => o.id), ...(router.swap?.output ?? [])]) {
            unresolved.set(key, warning);
            const prior = result.allocations[key];
            const credit = tx.events.find((e) => e.id === key);
            const debit = tx.events.find((e) => e.id === id);
            if (credit && debit && credit.ordinal < debit.ordinal && key !== snapshot.rootEventId) {
              if (prior) {
                prior.status = 'uncertain';
                prior.reason ??= warning;
                if (prior.amount === '0') prior.unavailable = true;
              } else
                result.allocations[key] = {
                  eventId: key,
                  amount: '0',
                  status: 'uncertain',
                  unavailable: true,
                  reason: warning,
                };
            }
          }
          unresolved.set(id, warning);
          continue;
        }
        const action = {
          ...router,
          swap: { owner, input: [id], output: outputs.map((o) => o.id) },
        };
        for (const key of [id, ...action.swap.output]) modeled.set(key, action);
        issues.set(router.id, reason);
      }
    }
    const conversions = new Map<
      string,
      {
        asset: string;
        inputs: number;
        amount: bigint;
        tracked: bigint;
        remainder: bigint;
        reason?: Cause;
      }
    >();
    for (const e of tx.events) {
      const n = BigInt(e.amount),
        src = get(e.source, e.asset),
        dst = get(e.target, e.asset);
      const allowed = !permittedTransfers || e.id === root.id || permittedTransfers.has(e.id);
      let attributed = 0n,
        reason = src.reason,
        display: bigint | undefined;
      if (e.kind === 'transfer' && src === dst) {
        // A token self-transfer is a no-op. A debit followed by a credit would
        // reorder FIFO lots or discard attribution when the edge is hidden.
        if (started)
          result.allocations[e.id] = { eventId: e.id, amount: '0', status: 'calculated' };
        if (e.id === untilEvent) {
          stop = true;
          break;
        }
        continue;
      }
      if (e.kind === 'wrap') {
        const native = get(e.source, SOL);
        attributed = take(native, n);
        reason = native.reason;
        if (e.id === root.id) {
          started = true;
          attributed = seed;
          reason = undefined;
        }
        if (!allowed) attributed = 0n;
        add(dst, n, attributed);
      } else if (e.kind === 'unwrap') {
        attributed = take(src, n);
        reason = src.reason;
        const native = get(e.target, SOL);
        if (e.id === root.id) {
          started = true;
          attributed = seed;
          reason = undefined;
        }
        if (!allowed) attributed = 0n;
        add(native, n, attributed);
      } else {
        attributed = e.kind === 'mint' ? 0n : take(src, n);
        reason = src.reason;
        if (e.id === root.id) {
          started = true;
          attributed = seed;
          reason = undefined;
        }
        if (hasRouter && attributed > 0n && allowed) inspectDebit(e.id);
        reason ??= unresolved.get(e.id);
        const swap = unresolved.has(e.id)
          ? undefined
          : (modeled.get(e.id) ??
            tx.actions.find((a) => a.swap?.input.includes(e.id) || a.swap?.output.includes(e.id)));
        if (swap?.swap) {
          if (swap.swap.input.includes(e.id)) {
            const c = conversions.get(swap.id) ?? {
              asset: e.asset.id,
              inputs: 0,
              amount: 0n,
              tracked: 0n,
              remainder: 0n,
            };
            c.inputs++;
            if (c.asset !== e.asset.id) c.asset = '';
            c.amount += n;
            // Excluded movements still debit the real lots. Only selected inputs
            // can transmit tracked units through the common swap output.
            if (allowed) c.tracked += attributed;
            else if (
              attributed > 0n &&
              swap.swap.input.some((id) => id === root.id || permittedTransfers?.has(id))
            )
              c.reason ??=
                'The path includes only part of this swap. Its individual input share is modeled.';
            c.reason ??= reason ?? e.warning;
            conversions.set(swap.id, c);
            display = allowed ? attributed : 0n;
            attributed = 0n;
          } else {
            const c = conversions.get(swap.id);
            if (c?.amount && c.asset && c.inputs === swap.swap.input.length) {
              const scaled = n * c.tracked + c.remainder;
              attributed = scaled / c.amount;
              c.remainder = scaled % c.amount;
              reason = c.reason;
              if (attributed > 0n && swap.program === JUPITER && e.id !== root.id) {
                const issue =
                  issues.get(swap.id) ?? 'The intermediate executions could not be verified.';
                if (issue) reason ??= 'Modeled across Jupiter endpoints. ' + issue;
              }
            } else {
              attributed = 0n;
              reason = 'The full same-asset swap input is unresolved at this output.';
            }
          }
        }
        if (e.id === root.id && !swap?.swap?.input.includes(e.id)) {
          attributed = seed;
          reason = undefined;
        }
        if (boundaries.has(e.id) && unresolved.has(e.id)) {
          display = allowed ? attributed : 0n;
          attributed = 0n;
          reason ??= unresolved.get(e.id);
        }
        if (!allowed) attributed = 0n;
        add(dst, n, attributed);
      }
      // Even a perfectly reconciled balance cannot prove a direct program
      // refund or its ordering. Carry that uncertainty through later spends.
      reason ??= e.warning ?? (e.id !== root.id ? unresolved.get(e.id) : undefined);
      if (allowed && (started || e.warning)) {
        const destination = e.kind === 'unwrap' ? get(e.target, SOL) : dst;
        destination.reason ??= reason;
      }
      if (started) {
        result.allocations[e.id] = {
          eventId: e.id,
          amount: (display ?? attributed).toString(),
          ...(boundaries.has(e.id) ? { swapInput: true } : {}),
          ...(unresolved.has(e.id) && !boundaries.has(e.id) && e.id !== root.id
            ? { unavailable: true }
            : {}),
          status: reason ? 'uncertain' : 'calculated',
          ...(typeof reason === 'object'
            ? {
                historyGap: reason,
                reason: `Full history for ${short(reason.address)} is unverified between slots ${reason.fromSlot} and ${reason.toSlot}.`,
              }
            : reason
              ? { reason }
              : {}),
        };
      }
      if (e.id === untilEvent) {
        stop = true;
        break;
      }
    }
    if (stop) break;
    // Mismatches after executing the full transaction invalidate downstream certainty.
    for (const b of balances) {
      const s = get(b.account, b.asset);
      if (sum(s, 'amount') !== BigInt(b.post)) {
        s.reason ??= 'The reconstructed balance differs from the recorded closing balance.';
      }
    }
  }
  if (ambiguousSlots.size)
    result.warnings.push(
      'Some transactions share a slot without transaction indices. Attribution is uncertain.',
    );
  for (const s of states.values())
    if (sum(s, 'tracked') || s.reason)
      result.balances.push({
        account: s.account,
        asset: s.asset,
        total: sum(s, 'amount').toString(),
        tracked: sum(s, 'tracked').toString(),
        uncertain: !!s.reason,
      });
  result.warnings = [...new Set(result.warnings)];
  return result;
}
export function coordination(snapshot: Snapshot) {
  const slots = new Map<number, typeof snapshot.transactions>();
  for (const t of snapshot.transactions)
    if (t.events.some((e) => e.kind === 'tip'))
      slots.set(t.slot, [...(slots.get(t.slot) ?? []), t]);
  return [...slots].flatMap(([slot, txs]) => {
    const orderedTx = txs.filter((t) => t.index !== null).sort((a, b) => a.index! - b.index!);
    const groups: typeof snapshot.groups = [];
    for (let i = 1; i < orderedTx.length; i++) {
      const a = orderedTx[i - 1],
        b = orderedTx[i];
      const shared = a.events.find(
        (e) => e.asset.mint !== 'SOL' && b.events.some((x) => x.asset.mint === e.asset.mint),
      );
      if (shared && b.index === a.index! + 1)
        groups.push({
          id: `coordination:${slot}:${a.index}`,
          kind: 'coordination',
          status: 'inferred',
          addresses: [...new Set([a.events[0]?.source, b.events[0]?.source].filter(Boolean))],
          signatures: [a.signature, b.signature],
          reasons: [
            'Adjacent transaction indices in the same slot',
            'Both pay a known Jito tip account',
            `Shared asset ${shared.asset.mint}`,
          ],
        });
    }
    return groups;
  });
}

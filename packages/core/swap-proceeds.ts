import type { Snapshot, TraceResult } from './types.js';
import { calculate } from './trace.js';

// A router authority can be shared by many unrelated traders. Follow the executed
// output only when every attributed movement at this authority agrees on its owner.
export function swapProceedsAtAuthority(s: Snapshot, address: string, existing?: TraceResult) {
  const receipts = new Map<string, { owner: string; protocol: string; input: boolean }>();
  for (const tx of s.transactions) {
    if (tx.failed) continue;
    for (const action of tx.actions) {
      const swap = action.swap;
      if (!swap || action.accounts.programAuthority !== address || swap.owner === address) continue;
      const ins = tx.events.filter((e) => swap.input.includes(e.id));
      const outs = tx.events.filter((e) => swap.output.includes(e.id));
      if (
        !ins.length ||
        !outs.length ||
        ins.length !== swap.input.length ||
        outs.length !== swap.output.length ||
        !ins.every((e) => e.targetOwner === address && e.sourceOwner === swap.owner) ||
        !outs.every((e) => e.sourceOwner === address && e.targetOwner === swap.owner)
      )
        continue;
      for (const e of [...ins, ...outs])
        receipts.set(e.id, {
          owner: swap.owner,
          protocol: action.protocol,
          input: swap.input.includes(e.id),
        });
    }
  }
  if (!receipts.size) return;
  const result = existing ?? calculate(s);
  let matched: { owner: string; protocol: string } | undefined;
  let inputs = 0,
    outputs = 0;
  const accounts = new Set([address]);
  for (const tx of s.transactions) {
    for (const balance of tx.balances) if (balance.owner === address) accounts.add(balance.account);
    for (const e of tx.events) {
      if ((e.sourceOwner ?? e.source) !== address && (e.targetOwner ?? e.target) !== address)
        continue;
      const allocation = result.allocations[e.id];
      if (!allocation || allocation.amount === '0') continue;
      const leg = receipts.get(e.id);
      if (
        !leg ||
        allocation.status !== 'calculated' ||
        (matched && (matched.owner !== leg.owner || matched.protocol !== leg.protocol))
      )
        return;
      matched = leg;
      if (leg.input) inputs++;
      else outputs++;
    }
  }
  if (
    inputs &&
    outputs &&
    matched &&
    !result.balances.some((b) => accounts.has(b.account) && b.tracked !== '0') &&
    !result.unlocated?.some((b) => accounts.has(b.account))
  )
    return { owner: matched.owner, protocol: matched.protocol };
}

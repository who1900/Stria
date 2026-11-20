import type { Action, NormalizedTransaction } from '../../../packages/core/types';

export function swapLegs(tx: NormalizedTransaction) {
  const legs = new Map<string, { action: Action; side: 'input' | 'output' }>();
  if (!tx.failed) {
    for (const action of tx.actions) {
      if (!action.swap) continue;
      for (const side of ['input', 'output'] as const) {
        for (const id of action.swap[side]) legs.set(id, { action, side });
      }
    }
  }
  return legs;
}

type SwapRole = 'Router authority' | 'Pool' | 'Pool vault' | 'Swap counterparty';
interface SwapAccount {
  protocol: string;
  role: SwapRole;
  signature: string;
  path: string;
}
const accountCache = new WeakMap<NormalizedTransaction[], Map<string, SwapAccount[]>>();
export function swapAccounts(transactions: NormalizedTransaction[]) {
  const cached = accountCache.get(transactions);
  if (cached) return cached;
  const index = new Map<string, SwapAccount[]>();
  for (const tx of transactions) {
    if (tx.failed) continue;
    const events = new Map(tx.events.map((e) => [e.id, e]));
    for (const action of tx.actions) {
      if (!action.swap) continue;
      const { owner, input, output } = action.swap;
      const add = (address: string | undefined, role: SwapRole) => {
        if (!address || address === owner) return;
        const entries = index.get(address) ?? [];
        if (!entries.some((x) => x.protocol === action.protocol && x.role === role)) {
          entries.push({
            protocol: action.protocol,
            role,
            signature: tx.signature,
            path: action.path,
          });
          index.set(address, entries);
        }
      };
      for (const [key, address] of Object.entries(action.accounts)) {
        const name = key.replace(/_/g, '').toLowerCase();
        if (name === 'saauthority') add(address, 'Router authority');
        if (['poolstate', 'lbpair', 'whirlpool', 'amm', 'pool', 'swapstate'].includes(name))
          add(address, 'Pool');
        if (/^(?:inputvault|outputvault|tokenvault[ab01]|reserve[xy]|vault[ab01])$/.test(name))
          add(address, 'Pool vault');
      }
      for (const [ids, side] of [
        [input, 'target'],
        [output, 'source'],
      ] as const) {
        for (const id of ids) {
          const e = events.get(id);
          if (!e) continue;
          for (const addr of [e[side], side === 'source' ? e.sourceOwner : e.targetOwner]) {
            if (!addr || index.get(addr)?.some((x) => x.protocol === action.protocol)) continue;
            add(addr, 'Swap counterparty');
          }
        }
      }
    }
  }
  for (const entries of index.values())
    entries.sort(
      (a, b) => Number(a.role === 'Swap counterparty') - Number(b.role === 'Swap counterparty'),
    );
  accountCache.set(transactions, index);
  return index;
}

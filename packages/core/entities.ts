import networks from '../../data/bridge-networks.json' with { type: 'json' };
import type { Action, Label, NormalizedTransaction, Snapshot } from './types.js';

const leaderboard = 'https://solscan.io/leaderboard/account';
const checked = '2026-11-19';
const accounts = [
  ['9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 'Binance 3', 'cex'],
  ['5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9', 'Binance 2', 'cex'],
  ['7mhcgF1DVsj5iv4CxZDgp51H6MBBwqamsH1KnqXhSRc5', 'Upbit hot wallet', 'cex'],
  [
    '4ZJhPQAgUseCsWhKvJLTmmRRUV74fdoTpQLNfKoekbPY',
    'Solana Foundation withdraw authority',
    'wallet',
  ],
  [
    '75NPzpxoh8sXGuSENFMREidq6FMzEx4g2AfcBEB6qjCV',
    'Binance BNSOL pool withdraw authority',
    'wallet',
  ],
  ['6iQKfEyhr3bZMotVkW6beNZz5CPAkiwvgV2CTje9pVSS', 'JitoSOL pool withdraw authority', 'wallet'],
] as const;
export const knownAccounts: Label[] = accounts.map(([address, label, category]) => ({
  address,
  label,
  category,
  source: leaderboard,
  updatedAt: checked,
}));
export function labelRole(label: Label) {
  return label.catalogRole ?? categoryName[label.category];
}
const labelIndexes = new WeakMap<Label[], Map<string, Label>>();
export function accountLabel(s: Snapshot, address: string) {
  let index = labelIndexes.get(s.labels);
  if (!index) {
    index = new Map();
    for (const label of s.labels) if (!index.has(label.address)) index.set(label.address, label);
    labelIndexes.set(s.labels, index);
  }
  return index.get(address) ?? knownAccounts.find((l) => l.address === address);
}
export function transactionServices(snapshot: Snapshot, tx: NormalizedTransaction) {
  const fee = tx.events.find((e) => e.path === 'fee' && e.kind === 'fee');
  const payer = fee && accountLabel(snapshot, fee.source);
  const byRole = (label: Label | undefined, roles: string[]) =>
    label &&
    ((label.catalogRole && roles.includes(label.catalogRole) && label.label) ||
      label.references?.find((ref) => roles.includes(ref.role))?.label);
  return {
    feePayer: byRole(payer, ['Published fee payer']),
    programs: [
      ...new Set(
        (tx.instructionPrograms ?? [])
          .map((a) =>
            byRole(accountLabel(snapshot, a), [
              'NFT marketplace',
              'Bridge account',
              'Exchange program',
              'Payment service',
            ]),
          )
          .filter((p): p is string => !!p),
      ),
    ],
  };
}
export const categoryName = {
  cex: 'Exchange wallet',
  wallet: 'Labelled account',
  bridge: 'Bridge program',
  program: 'Program',
  tip: 'Tip account',
};
export function serviceBoundary(s: Snapshot, address: string) {
  const label = accountLabel(s, address);
  return label && label.category !== 'wallet' ? label : undefined;
}

export function bridgeDestination(action: Action) {
  const raw = action.bridge?.destination;
  const directory: Record<string, { source: string; names: Record<string, string> }> = {
    CCTP: networks.circle,
    'CCTP v2': networks.circle,
    Wormhole: networks.wormhole,
    'Mayan Swift': networks.wormhole,
    'Mayan Swift v2': networks.wormhole,
    'deBridge DLN': networks.dln,
    'Allbridge Core': networks.allbridge,
  };
  const entry = directory[action.protocol];
  // Older DLN snapshots stored the big-endian bytes32 as bare hex.
  const id =
    raw && action.protocol === 'deBridge DLN' && /^[a-f\d]{64}$/i.test(raw)
      ? BigInt('0x' + raw).toString()
      : raw;
  return {
    name: (id && entry?.names[id]) || (id ? 'Chain ' + id : 'Unknown network'),
    id,
    source: entry?.source,
  };
}

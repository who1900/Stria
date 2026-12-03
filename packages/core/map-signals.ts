import { addressWarnings, warningStatus } from './address-warnings.js';
import { accountLabel, bridgeDestination, labelRole } from './entities.js';
import { incidentAddress } from './incidents.js';
import type { Action, Event, Snapshot } from './types.js';

export type MapSignalKind =
  | 'exchange'
  | 'swap'
  | 'bridge'
  | 'collateral'
  | 'lending'
  | 'multisig'
  | 'staking'
  | 'service'
  | 'risk';
export interface MapSignal {
  kind: MapSignalKind;
  role: string;
  label: string;
  detail: string;
  source: string;
  address?: string;
}

const operationLabels = {
  'collateral-deposit': ['collateral', 'Collateral deposit', 'Kamino'],
  'collateral-withdraw': ['collateral', 'Collateral withdrawal', 'Kamino'],
  'lending-borrow': ['lending', 'Loan proceeds', 'Kamino'],
  'lending-repay': ['lending', 'Loan repayment', 'Kamino'],
  'multisig-execution': ['multisig', 'Multisig execution', 'Squads'],
  'staking-deposit': ['staking', 'Stake pool deposit', 'SPL Stake Pool'],
} as const;

function bridgePrincipal(action: Action, e: Event) {
  const a = action.accounts;
  if (e.kind === 'burn') {
    return (
      (e.source === a.burn_token_account && e.asset.mint === a.burn_token_mint) ||
      (e.source === a.from && e.asset.mint === a.mint)
    );
  }
  return (
    e.kind === 'transfer' &&
    ((e.source === a.makerWallet &&
      e.target === a.giveOrderWallet &&
      e.asset.mint === a.tokenMint) ||
      (e.source === a.user_token && e.target === a.bridge_token && e.asset.mint === a.mint) ||
      (e.source === a.from && e.target === a.custody && e.asset.mint === a.mint))
  );
}

const exchangeRoles = new Set(['Exchange wallet', 'Exchange account', 'Instant exchange wallet']);
const serviceRoles = new Set([
  'Payment service',
  'Listed x402 payee',
  'NFT marketplace',
  'Governance',
  'Infrastructure',
  'DeFi account',
  'Exchange pool account',
  'Bridge account',
  'NFT infrastructure',
  'Application',
]);

function endpointSignals(s: Snapshot, address: string, side: 'source' | 'target') {
  const prefix = side === 'source' ? 'From' : 'To';
  const signals: MapSignal[] = [];
  const incident = incidentAddress(address);
  if (incident)
    signals.push({
      kind: 'risk',
      role: 'risk-' + side + '-incident',
      address,
      label: prefix + ' incident address',
      detail: incident.name + ' · ' + incident.role,
      source: incident.source,
    });
  for (const w of addressWarnings(address, s.addressWarnings)) {
    signals.push({
      kind: 'risk',
      role: 'risk-' + side + '-' + w.status,
      address,
      label: prefix + ' address · ' + warningStatus[w.status],
      detail: warningStatus[w.status] + ' · ' + w.title + ' · ' + w.publisher,
      source: w.source,
    });
  }
  const record = accountLabel(s, address);
  if (!record) return signals;
  for (const r of [
    { label: record.label, role: labelRole(record), source: record.source },
    ...(record.references ?? []),
  ]) {
    const exchange = exchangeRoles.has(r.role);
    const staking = r.role === 'Staking';
    if (!exchange && !staking && !serviceRoles.has(r.role)) continue;
    const kind = exchange ? 'exchange' : staking ? 'staking' : 'service';
    const role = exchange
      ? 'exchange-' + (side === 'source' ? 'outflow' : 'inflow')
      : kind + '-' + side;
    if (signals.some((v) => v.role === role && v.detail === r.role + ' · ' + r.label)) continue;
    const noun = exchange ? 'exchange' : staking ? 'staking account' : r.role.toLowerCase();
    signals.push({
      kind,
      role,
      address,
      label: prefix + ' ' + noun,
      detail: r.role + ' · ' + r.label,
      source: r.source,
    });
  }
  return signals;
}

export const mapSignalPriority: Readonly<Record<MapSignalKind, number>> = {
  risk: 0,
  bridge: 1,
  collateral: 2,
  lending: 3,
  swap: 4,
  multisig: 5,
  exchange: 6,
  staking: 7,
  service: 8,
};
const cache = new WeakMap<
  Snapshot['transactions'],
  {
    labels: Snapshot['labels'];
    warnings: Snapshot['addressWarnings'];
    result: Map<string, MapSignal[]>;
  }
>();

/** A signal describes one movement and exposes the evidence that justified it. */
export function mapSignals(s: Snapshot): ReadonlyMap<string, readonly MapSignal[]> {
  const previous = cache.get(s.transactions);
  if (previous && previous.labels === s.labels && previous.warnings === s.addressWarnings)
    return previous.result;
  const result = new Map<string, MapSignal[]>();
  const endpoints = {
    source: new Map<string, MapSignal[]>(),
    target: new Map<string, MapSignal[]>(),
  };
  for (const tx of s.transactions) {
    if (tx.failed) continue;
    const actions = new Map(tx.actions.map((a) => [a.id, a]));
    const legs = new Map<string, { a: Action; side: 'input' | 'output' }>();
    for (const a of tx.actions)
      if (a.kind === 'swap' && a.swap) {
        for (const side of ['input', 'output'] as const)
          for (const id of a.swap[side]) legs.set(id, { a, side });
      }
    const special = new Map<string, MapSignal>();
    for (const a of tx.actions) {
      const swap = a.poolSwap;
      if (!swap) continue;
      const reward = swap.cashback;
      if (reward)
        special.set(reward.transfer, {
          kind: 'swap',
          role: 'cashback',
          label: 'PumpSwap cashback',
          detail: 'Accrued in the volume accumulator · event ' + reward.eventPath,
          source: a.source,
        });
      const kind = swap.settlement?.kind;
      if (kind === 'lend-redeem' || kind === 'hylo-exchange') {
        const lending = kind === 'lend-redeem';
        for (const id of [swap.input, swap.output])
          special.set(id, {
            kind: lending ? 'lending' : 'swap',
            role: kind,
            label: lending
              ? id === swap.input
                ? 'Lending shares burned'
                : 'Redemption proceeds'
              : 'Hylo exchange',
            detail: a.protocol + ' · ' + a.instruction + ' · instruction ' + a.path,
            source: a.source,
          });
      }
    }
    for (const e of tx.events) {
      if (!['burn', 'transfer'].includes(e.kind) || BigInt(e.amount) <= 0n) continue;
      const signals: MapSignal[] = [];
      for (const ev of e.movementEvidence ?? []) {
        const [kind, title, protocol] = operationLabels[ev.role];
        signals.push({
          kind,
          role: ev.role,
          label: title + ' · ' + protocol,
          detail:
            protocol +
            ' · ' +
            ev.instruction +
            ' · instruction ' +
            ev.path +
            (ev.multisigConfig ? ' · multisig ' + ev.multisigConfig : ''),
          source: ev.source,
          address: ev.address,
        });
      }
      const leg = legs.get(e.id);
      const specific = special.get(e.id);
      if (specific) signals.push(specific);
      else if (leg && e.kind === 'transfer')
        signals.push({
          kind: 'swap',
          role: 'swap-' + leg.side,
          label: 'Swap ' + leg.side + ' · ' + leg.a.protocol,
          detail: leg.a.instruction + ' · instruction ' + leg.a.path,
          source: leg.a.source,
        });
      const a = e.actionId && actions.get(e.actionId);
      if (a && a.kind === 'bridge' && a.bridge && bridgePrincipal(a, e)) {
        const destination = bridgeDestination(a);
        signals.push({
          kind: 'bridge',
          role: 'bridge-source',
          label: 'Bridge · ' + a.protocol,
          detail:
            'Source-side ' +
            a.instruction +
            (destination.id ? ' → ' + destination.name : '') +
            ' · destination receipt requires separate evidence',
          source: a.source,
          address: e.kind === 'transfer' ? e.target : undefined,
        });
      }
      if (e.kind === 'transfer' && (e.sourceOwner ?? e.source) !== (e.targetOwner ?? e.target)) {
        for (const side of ['target', 'source'] as const) {
          for (const address of new Set([
            e[side],
            side === 'target' ? e.targetOwner : e.sourceOwner,
          ])) {
            if (!address) continue;
            let records = endpoints[side].get(address);
            if (!records) {
              records = endpointSignals(s, address, side);
              endpoints[side].set(address, records);
            }
            signals.push(...records);
          }
        }
      }
      if (signals.length)
        result.set(
          e.id,
          signals.sort((a, b) => mapSignalPriority[a.kind] - mapSignalPriority[b.kind]),
        );
    }
  }
  cache.set(s.transactions, { labels: s.labels, warnings: s.addressWarnings, result });
  return result;
}

import records from '../../data/incidents.json' with { type: 'json' };
import type { Event, Snapshot, Model } from './types.js';
import { calculate } from './trace.js';

// Exact mainnet addresses from public incident reports. Labels describe the
// documented address only; they never propagate through payments or ownership guesses.
const registry = new Map<string, (typeof records)[number]>();
for (const record of records)
  for (const address of record.addresses) {
    if (registry.has(address)) throw new Error('Duplicate incident address: ' + address);
    registry.set(address, record);
  }
export const incidentAddress = (address: string) => registry.get(address);
export function directIncident(e: Event) {
  if (
    e.kind !== 'transfer' ||
    BigInt(e.amount) <= 0n ||
    e.target === e.source ||
    (e.sourceOwner ?? e.source) === (e.targetOwner ?? e.target)
  )
    return;
  const address = [e.target, e.targetOwner].find((v): v is string => !!v && registry.has(v));
  return address ? { address, record: registry.get(address)! } : undefined;
}

const cache = new WeakMap<Snapshot, Map<Model, ReturnType<typeof calculate>>>();
export function incidentAllocations(s: Snapshot, e: Event) {
  if (directIncident(e)) return modelAllocations(s, e);
}
export function modelResult(s: Snapshot, model: Model) {
  let results = cache.get(s);
  if (!results) {
    results = new Map();
    cache.set(s, results);
  }
  let result = results.get(model);
  if (!result) {
    result = calculate(model === s.model ? s : { ...s, model });
    results.set(model, result);
  }
  return result;
}
export function modelAllocations(s: Snapshot, e: Event) {
  if (!s.rootEventId) return;
  const values = (['LIFO', 'FIFO', 'HAIRCUT'] as const).map((model) => ({
    model,
    allocation: modelResult(s, model).allocations[e.id],
  }));
  return values.every((v) => v.allocation) ? values : undefined;
}

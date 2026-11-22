import { eventList } from './Graph';
import type { Snapshot } from '../../../packages/core/types';

export function initialEvidenceStep(snapshot: Snapshot) {
  const events = eventList(snapshot);
  const end = snapshot.view.connectionPath?.at(-1);
  const index = end ? events.findIndex((e) => e.id === end) : -1;
  return index >= 0 ? index : Math.max(0, events.length - 1);
}

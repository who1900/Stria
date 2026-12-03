import type { Event } from './types.js';
import type { invocationRecords } from './invocation-records.js';
export type Leg = {
  pool: string;
  source: string;
  into: string;
  out: string;
  target: string;
  inputMint?: string;
  outputMint?: string;
};
export type Layout = {
  instruction: string;
  args?: Record<string, unknown>;
  source?: string;
  user: string;
  legs: Leg[][];
  feeTargets?: string[];
  settlement?: string;
  inferred?: boolean;
  validate?: (
    input: Event,
    output: Event,
    events: Event[],
    authority: string | undefined,
    inputAuthority: string | undefined,
    evidence: {
      slot: number;
      records: () => ReturnType<typeof invocationRecords>;
      children: () => { accounts: string[]; data: string }[];
    },
  ) => boolean;
};
export function bindAccounts(a: string[]) {
  const leg = (
    pool: number,
    source: number,
    into: number,
    out: number,
    target: number,
    im?: number,
    om?: number,
  ): Leg => ({
    pool: a[pool],
    source: a[source],
    into: a[into],
    out: a[out],
    target: a[target],
    inputMint: im === undefined ? undefined : (a[im] ?? ''),
    outputMint: om === undefined ? undefined : (a[om] ?? ''),
  });
  return leg;
}

import bs58 from 'bs58';
import schema from './jupiter-schema.json' with { type: 'json' };
import { exactFields, isAnchorEvent } from './idl.js';
import { manifest, otherLayout } from './other-markets.js';
import { aggregateMatches, splitCandidates, type Step } from './jupiter-aggregate.js';
import {
  TOKEN,
  TOKEN22,
  type Action,
  type ZeroExecution,
  type NormalizedTransaction,
} from './types.js';

const eventAuthority = schema.instructions[0].accounts.find(
  (a) => a.name === 'event_authority',
)!.address;
type Fill = {
  amm: string;
  input_mint: string;
  output_mint: string;
  input_amount: string;
  output_amount: string;
};
const tag = (bytes: Uint8Array, offset: number, d: number[]) =>
  d.every((v, i) => bytes[offset + i] === v);
function fills(bytes: Uint8Array): Fill[] | undefined {
  if (!isAnchorEvent(bytes)) return;
  const event = schema.events.find((e) => tag(bytes, 8, e.discriminator));
  if (!event) return;
  const fields = schema.types.find((t) => t.name === event.name)!.type.fields!;
  const data = exactFields(bytes.subarray(16), schema.types, fields);
  return event.name === 'SwapEvent' ? [data] : data.swap_events;
}

// A planned split can execute with zero size. Require the actual book call,
// both zero SPL instructions and (below) the matching Jupiter execution report.
function emptyBook(
  tx: NormalizedTransaction,
  inner: any[],
  j: number,
  top: number,
  key: (a: string | number) => string,
) {
  const ix = inner[j],
    accounts = (ix.accounts ?? []).map(key);
  if (!ix.data) return;
  const bytes = bs58.decode(ix.data);
  const layout = otherLayout(manifest, bytes, accounts);
  if (layout?.instruction !== 'swap_v2' || bytes.slice(1, 17).some(Boolean)) return;
  const leg = layout.legs[0][0];
  if (!leg.pool || !layout.user || !accounts[9] || !accounts[11]) return;
  const transfers = [];
  for (let k = j + 1; k < inner.length; k++) {
    const child = inner[k];
    if (child.stackHeight == null) return;
    if (child.stackHeight <= ix.stackHeight) break;
    const program = key(child.programId ?? child.programIdIndex);
    if (child.stackHeight !== ix.stackHeight + 1 || ![TOKEN, TOKEN22].includes(program)) return;
    const events = tx.events.filter((e) => e.path === top + '.' + k);
    if (
      events.length !== 1 ||
      events[0].kind !== 'transfer' ||
      events[0].amount !== '0' ||
      events[0].program !== program
    )
      return;
    transfers.push(events[0]);
  }
  if (transfers.length !== 2) return;
  const [input, output] = transfers;
  if (
    input.source !== leg.source ||
    input.target !== leg.into ||
    output.source !== leg.out ||
    output.target !== leg.target ||
    input.asset.mint !== accounts[bytes[17] ? 9 : 11] ||
    output.asset.mint !== accounts[bytes[17] ? 11 : 9] ||
    input.asset.mint === output.asset.mint
  )
    return;
  return { market: leg.pool, input, output };
}

type Report = { fill: Fill; path: string; index: number; position: number };
type Stage =
  | { action: Action; position: number }
  | { empty: NonNullable<ReturnType<typeof emptyBook>>; position: number };

function amounts({ fill, path, index }: Report) {
  return {
    path,
    index,
    inputMint: fill.input_mint,
    outputMint: fill.output_mint,
    inputAmount: fill.input_amount,
    outputAmount: fill.output_amount,
  };
}

function combined(
  report: Report,
  routerPath: string,
  stepIndex: number,
  variant: string,
  paths: string[],
) {
  return {
    ...amounts(report),
    variant,
    paths,
    routerPath,
    stepIndex,
    reportedProgram: report.fill.amm,
  };
}

// DynamicV2 can report a single total for several candidate pools. Match
// contiguous prefixes only. Each state records how many CPIs have been
// consumed; null means two or more partitions led there. Never guess between
// partitions, skip unknown CPIs or cross a report boundary.
function align(
  tx: NormalizedTransaction,
  routerPath: string,
  reports: Report[],
  stages: Stage[],
  plan?: Step[],
) {
  if (stages.length < reports.length) return;
  let states = new Map<number, Stage[][] | null>([[0, []]]);
  for (const [i, report] of reports.entries()) {
    const swap = plan?.[i].swap;
    const { limit } = splitCandidates(swap);
    const next = new Map<number, Stage[][] | null>();
    const lastInBatch = reports[i + 1]?.position !== report.position;
    for (const [start, prefix] of states) {
      const group: Stage[] = [];
      const paths: string[] = [];
      const max = Math.min(Math.max(1, limit), stages.length - start - (reports.length - i - 1));
      for (let n = 1; n <= max; n++) {
        const stage = stages[start + n - 1];
        if (stage.position >= report.position) break;
        if ('action' in stage) {
          paths.push(stage.action.path);
        } else if (n > 1 || report.fill.amm !== manifest) break;
        group.push(stage);
        const end = start + n;
        if (lastInBatch && stages[end]?.position < report.position) continue;
        // A split report can name only its final venue. Earlier calls still
        // have to bind to distinct decoded candidates and the exact totals.
        if ('action' in stage && stage.action.program !== report.fill.amm) continue;
        if (
          n > 1 &&
          (paths.length !== n ||
            !aggregateMatches(tx, combined(report, routerPath, i, swap!.variant, paths)))
        )
          continue;
        next.set(end, next.has(end) || !prefix ? null : [...prefix, [...group]]);
      }
    }
    if (!next.size) return;
    states = next;
  }
  return states.get(stages.length) ?? undefined;
}

// Scope by call depth, not just signature. The event's "amm" field is the
// invoked program. It cannot establish which of that program's pools was used.
export function verifyJupiter(tx: NormalizedTransaction, raw: any) {
  if (tx.failed) return;
  const routers = tx.actions.filter((a) => a.program === schema.program && a.args.marketPlanSteps);
  if (!routers.length) return;
  // On upgrades the old snapshot may already contain execution evidence.
  // A failed recheck must not leave a stale match attached to a leg.
  for (const { poolSwap } of tx.actions)
    if (poolSwap) {
      delete poolSwap.jupiterEvent;
      delete poolSwap.executionOnly;
      delete poolSwap.aggregateEvent;
    }
  const msg = raw.transaction.message,
    loaded = raw.meta.loadedAddresses;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(...(loaded?.writable ?? []), ...(loaded?.readonly ?? []));
  const key = (k: number | string): string => (typeof k === 'number' ? keys[k] : k);
  const program = (ix: any) => key(ix.programId ?? ix.programIdIndex);
  for (const router of routers) {
    delete router.zeroExecutions;
    if (router.args.jupiterSchema) {
      router.args = {
        marketCalls: router.args.marketCalls,
        marketPlanSteps: router.args.marketPlanSteps,
      };
    }
    const [top, at = -1] = router.path.split('.').map(Number);
    const inner = raw.meta.innerInstructions?.find((g: any) => g.index === top)?.instructions ?? [];
    const ix = at < 0 ? msg.instructions[top] : inner[at];
    if (!ix?.data || program(ix) !== schema.program) continue;
    const bytes = bs58.decode(ix.data),
      spec = schema.instructions.find((s) => tag(bytes, 0, s.discriminator));
    if (!spec) continue;
    const accounts = (ix.accounts ?? []).map(key);
    if (
      spec.accounts.some(
        (a, i) =>
          !accounts[i] ||
          (a.address && accounts[i] !== a.address) ||
          (a.name === 'program' && accounts[i] !== schema.program),
      )
    )
      continue;
    // The plan and the emitted execution records have separate schemas.
    // An unknown plan extension invalidates adapter labels, but the router can
    // still publish fully decodable amounts for each directly observed CPI.
    // Replace the legacy combined diagnostic only for the call being rechecked.
    const obsolete =
      'Jupiter ' +
      router.path +
      ' · Cannot verify the full plan or execution event against the pinned IDL (';
    tx.warnings = tx.warnings.filter((w) => !w.startsWith(obsolete));
    const count = Number(router.args.marketPlanSteps);
    let plan: Step[] | undefined;
    let decoded: Record<string, unknown> | undefined;
    try {
      decoded = exactFields(bytes.subarray(8), schema.types, spec.args);
    } catch (error) {
      const warning =
        'Jupiter ' +
        router.path +
        ' · Plan not fully decoded (' +
        (error as Error).message +
        '). Execution events are checked separately.';
      if (!tx.warnings.includes(warning)) tx.warnings.push(warning);
    }
    if (decoded) {
      if (
        !Array.isArray(decoded.route_plan) ||
        !decoded.route_plan.length ||
        decoded.route_plan.length !== count
      )
        continue;
      plan = decoded.route_plan;
      router.args = {
        marketCalls: router.args.marketCalls,
        marketPlanSteps: count,
        ...decoded,
        jupiterSchema: schema.sha256,
      };
      router.instruction = spec.name;
      router.source = schema.source;
      tx.warnings = tx.warnings.filter(
        (w) =>
          !w.startsWith('Jupiter ' + router.path + ': Unknown enum') &&
          !w.startsWith('Jupiter ' + router.path + ': Truncated instruction'),
      );
    }
    try {
      const depth = at < 0 ? 1 : ix.stackHeight;
      if (!depth) continue;
      const reports: Report[] = [];
      const stages: Stage[] = [];
      let complete = true;
      for (let j = at + 1; j < inner.length; j++) {
        const child = inner[j];
        if (child.stackHeight == null) {
          complete = false;
          break;
        }
        if (child.stackHeight <= depth) break;
        if (child.stackHeight !== depth + 1) continue;
        const path = top + '.' + j;
        if (program(child) === schema.program) {
          if (
            child.accounts?.length !== 1 ||
            key(child.accounts[0]) !== eventAuthority ||
            !child.data
          )
            continue;
          const batch = fills(bs58.decode(child.data));
          if (!batch) continue;
          // A legacy event closes a single execution. V2 publishes the vector
          // together. Never pair a report with a later or unrelated call.
          if (!batch.length || stages.length < reports.length + batch.length) {
            complete = false;
            break;
          }
          batch.forEach((fill, index) => reports.push({ fill, index, path, position: j }));
        } else {
          if (program(child) === manifest) {
            const empty = emptyBook(tx, inner, j, top, key);
            if (empty) {
              stages.push({ empty, position: j });
              continue;
            }
          }
          for (const action of tx.actions)
            if (action.poolSwap && action.path === path && action.program === program(child))
              stages.push({ action, position: j });
        }
      }
      if (!complete || reports.length !== count) continue;
      const observed = new Set(stages.map((stage) => top + '.' + stage.position));
      if (
        Object.keys((router.args.marketCalls ?? {}) as object).some((path) => !observed.has(path))
      )
        continue;
      const groups = align(tx, router.path, reports, stages, plan);
      if (!groups) continue;
      const zeros: ZeroExecution[] = [];
      const aligned = groups.every(([stage], i) => {
        const { fill, path } = reports[i];
        if (reports[i].position <= stage.position) return false;
        if ('action' in stage) return true; // Program identity already checked in align().
        const { market, input, output } = stage.empty;
        if (
          plan?.[i].swap.variant !== 'Manifest' ||
          fill.amm !== manifest ||
          fill.input_amount !== '0' ||
          fill.output_amount !== '0' ||
          fill.input_mint !== input.asset.mint ||
          fill.output_mint !== output.asset.mint
        )
          return false;
        zeros.push({
          path: top + '.' + stage.position,
          report: path,
          market,
          input: input.id,
          output: output.id,
        });
        return true;
      });
      if (!aligned) continue;
      if (zeros.length) router.zeroExecutions = zeros;
      groups.forEach((group, i) => {
        const paths = group.map((s) => top + '.' + s.position);
        const totals = amounts(reports[i]);
        for (const stage of group) {
          if (!('action' in stage)) continue;
          const swap = stage.action.poolSwap!;
          if (!plan) swap.executionOnly = totals;
          else if (group.length > 1)
            swap.aggregateEvent = combined(reports[i], router.path, i, plan[i].swap.variant, paths);
          else swap.jupiterEvent = { ...totals, variant: plan[i].swap.variant };
        }
      });
    } catch (error) {
      const warning =
        'Jupiter ' +
        router.path +
        ' · Cannot verify execution events against the pinned IDL (' +
        (error as Error).message +
        ').';
      if (!tx.warnings.includes(warning)) tx.warnings.push(warning);
    }
  }
}

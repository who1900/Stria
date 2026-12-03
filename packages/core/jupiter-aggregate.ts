import { JUPITER } from './pool-routers.js';
import type { Action, NormalizedTransaction } from './types.js';

type Aggregate = NonNullable<NonNullable<Action['poolSwap']>['aggregateEvent']>;
export type Step = { swap: { variant: string; fields?: unknown[] } };

// CandidateSwap variants from the pinned IDL and venue program identities
// from https://lite-api.jup.ag/swap/v1/program-id-to-label. Bind by public
// key. Neither user-editable labels nor quoted split weights prove execution.
const programs: [RegExp, string][] = [
  [/^HumidiFi(?:V2|Router(?:V[23])?)?$/, '9H6tua7jkLhdm3w8BvgpTn5LZNU7g4ZynDmCiNN3q6Rp'],
  [/^TesseraV(?:V[23])?$/, 'TessVdML9pBGgG9yGks7o4HewRaXVAMuoVj4x83GLQH'],
  [/^RaydiumV2$/, '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8'],
  [/^RaydiumClmm(?:V2)?$/, 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK'],
  [/^Whirlpool(?:V2)?$/, 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'],
  [/^ZeroFi(?:SwapV[23])?$/, 'ZERor4xhbUycZ6gb9ntrhqscUcZmAbQDjEAtCf4hbZY'],
  [/^BisonFi(?:V2|MarketBacked(?:V[23])?)$/, 'BiSoNHVpsVZW2F7rx2eQ59yQwKxzU5NvBcmKshCSUypi'],
  [/^GoonFiV[234]$/, 'goonuddtQRrWqqn5nFyczVKaie28f3kDkHWkHtURSLE'],
];

export function splitCandidates(swap?: Step['swap']) {
  const candidates = swap?.fields?.[0],
    max = Number(swap?.fields?.[2]);
  if (swap?.variant !== 'DynamicV2' || !Array.isArray(candidates) || !Number.isSafeInteger(max))
    return { limit: 1, programs: [] as (string | undefined)[] };
  return {
    limit: Math.min(candidates.length, max),
    programs: candidates.map(
      (c) => programs.find(([pattern]) => pattern.test(c?.candidate_swap?.variant))?.[1],
    ),
  };
}

// Recheck the live journal as well as the original decode. Transfer fees can
// change the net amount after the Jupiter event was read. No inferred fee or
// pro-rata share is used to turn a grouped report into individual evidence.
export function aggregateMatches(tx: NormalizedTransaction, report: Aggregate) {
  if (report.paths.length < 2 || report.inputMint === report.outputMint) return false;
  const router = tx.actions.find((a) => a.path === report.routerPath && a.program === JUPITER);
  if (!router?.args.jupiterSchema) return false;
  const calls = router.args.marketCalls as Record<string, string> | undefined;
  const plan = router.args.route_plan as Step[] | undefined;
  const swapPlan = plan?.[report.stepIndex]?.swap;
  const candidates = splitCandidates(swapPlan);
  if (swapPlan?.variant !== report.variant || report.paths.length > candidates.limit) return false;
  let previous: Action | undefined, source: string | undefined, target: string | undefined;
  let debit = 0n,
    credit = 0n;
  const used = new Set<string>();
  for (const path of report.paths) {
    const [top, at] = path.split('.');
    const action = tx.actions.find((a) => a.path === path && a.poolSwap);
    const swap = action?.poolSwap;
    if (
      !action ||
      !swap ||
      swap.fees?.length ||
      !action.innerEnd ||
      calls?.[path] !== action.program
    )
      return false;
    // Two fills on one program need two distinct candidates. A quoted
    // zero-weight candidate can still be used when the router requotes.
    const candidate = candidates.programs.indexOf(action.program);
    if (candidate < 0) return false;
    candidates.programs.splice(candidate, 1);
    const end = action.innerEnd;
    if (previous && (previous.path.split('.')[0] !== top || previous.innerEnd !== Number(at)))
      return false;
    const input = tx.events.find((e) => e.id === swap.input),
      output = tx.events.find((e) => e.id === swap.output);
    if (
      !input ||
      !output ||
      input.asset.mint !== report.inputMint ||
      output.asset.mint !== report.outputMint
    )
      return false;
    // A coincidental gross match must not hide another debit or rebate in
    // either traded asset inside the same venue invocation.
    if (
      tx.events.some((e) => {
        if (
          e === input ||
          e === output ||
          ![report.inputMint, report.outputMint].includes(e.asset.mint)
        )
          return false;
        const [parent, index] = e.path.split('.');
        return (
          parent === top &&
          Number(index) > Number(at) &&
          Number(index) < end &&
          BigInt(e.amount) > 0n
        );
      })
    )
      return false;
    for (const e of [input, output]) {
      const [parent, index] = e.path.split('.');
      if (
        used.has(e.id) ||
        parent !== top ||
        !(Number(index) > Number(at) && Number(index) < action.innerEnd) ||
        e.kind !== 'transfer' ||
        e.source === e.target ||
        BigInt(e.amount) <= 0n
      )
        return false;
      used.add(e.id);
    }
    source ??= input.source;
    target ??= output.target;
    if (input.source !== source || output.target !== target) return false;
    debit += BigInt(input.amount);
    credit += BigInt(output.amount);
    previous = action;
  }
  return (
    previous?.program === report.reportedProgram &&
    String(debit) === report.inputAmount &&
    String(credit) === report.outputAmount
  );
}

import { JUPITER } from './pool-routers.js';
import { SOL, WSOL, type Action, type Event, type NormalizedTransaction } from './types.js';

export interface MarketMovement {
  event: Event;
  nextActionId?: string;
  mixed: boolean;
  /** Same-asset bounds in raw units, never additive across branches. */
  minAmount: string;
  maxAmount: string;
}
export interface MarketLeg {
  action: Action & { poolSwap: NonNullable<Action['poolSwap']> };
  input: Event;
  output: Event;
  onward: MarketMovement[];
  receipts: Event[];
}
// Compare the router's own execution record to the venue transfers at display
// time. Token-2022 schedules may split a gross transfer after initial decoding.
export function jupiterComparison(tx: NormalizedTransaction, leg: MarketLeg) {
  const { action, input, output } = leg,
    swap = action.poolSwap,
    e = swap.jupiterEvent;
  if (!e) return 'absent';
  const native = (mint: string) => (mint === SOL.mint ? WSOL : mint);
  if (
    native(e.inputMint) !== native(input.asset.mint) ||
    native(e.outputMint) !== native(output.asset.mint)
  )
    return 'different-mints';
  if (e.inputAmount === input.amount && e.outputAmount === output.amount)
    return e.inputMint === input.asset.mint && e.outputMint === output.asset.mint
      ? 'exact'
      : 'native';
  let debit = BigInt(input.amount),
    credit = BigInt(output.amount);
  for (const fee of tx.events) {
    if (!swap.fees?.includes(fee.id)) continue;
    if (fee.source === input.source && fee.asset.mint === input.asset.mint)
      debit += BigInt(fee.amount);
    if (fee.id === swap.hostRebate && fee.asset.mint === output.asset.mint)
      credit += BigInt(fee.amount);
    if (fee.source === output.target && fee.asset.mint === output.asset.mint)
      credit -= BigInt(fee.amount);
  }
  if (String(debit) === e.inputAmount && String(credit) === e.outputAmount) return 'fees';
  if (
    swap.settlement?.kind === 'rfq' &&
    action.args.inputBudget === e.inputAmount &&
    output.amount === e.outputAmount
  )
    return 'quote-budget';
  return 'different-amounts';
}

export interface MarketRoute {
  router?: Action;
  legs: MarketLeg[];
  inputs: Event[];
  receipts: Event[];
  warnings: string[];
  circularSettlement?: boolean;
}

export function nonPoolReason(program: string) {
  if (program === 'fd3nMFYTQjX1yr5ER8u7tPdHJB7qt8RpDpNtLQX2Br5')
    return 'Jupiter RFQ call found. The maker and settlement could not be verified.';
  if (program === 'stkitrT1Uoy18Dk1fTrgPw8W6MVzoCfYoAFT4MLsmhq')
    return 'Sanctum call found. The staking operation could not be verified.';
}

export function nonPoolReasons(actions: Action[], path?: string) {
  return [
    ...new Set(
      actions
        .filter((a) => a.program === JUPITER && (!path || contains(a, path)))
        .flatMap((a) => Object.entries((a.args.marketCalls as Record<string, string>) ?? {}))
        .filter(
          ([p, program]) =>
            !actions.some((a) => a.path === p && a.program === program && a.poolSwap),
        )
        .map(([, program]) => program)
        .flatMap((program) => nonPoolReason(program) ?? []),
    ),
  ];
}

function contains(parent: Action, path: string) {
  if (parent.path === path) return true; // One instruction can execute two pools.
  const [top, index] = path.split('.');
  const [outer, from] = parent.path.split('.');
  return (
    top === outer &&
    index !== undefined &&
    (from === undefined ||
      (parent.innerEnd !== undefined &&
        Number(index) > Number(from) &&
        Number(index) < parent.innerEnd))
  );
}

const key = (account: string, mint: string) => account + '/' + mint;
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
type Funds = { total?: bigint; low: bigint; high: bigint };

// Follow actual debits from the credited token account, stopping at a new
// conversion. A shared owner, a matching amount or proximity alone is not a link.
function movements(
  tx: NormalizedTransaction,
  events: Event[],
  root: Event,
  inputs: Map<string, string>,
) {
  const result: MarketMovement[] = [];
  const funds = new Map<string, Funds>();
  for (const b of tx.balances)
    funds.set(key(b.account, b.asset.mint), { total: BigInt(b.pre), low: 0n, high: 0n });
  function get(account: string, mint: string): Funds {
    const k = key(account, mint);
    let balance = funds.get(k);
    if (!balance) {
      balance = { low: 0n, high: 0n };
      funds.set(k, balance);
    }
    return balance;
  }
  for (const event of events) {
    const n = BigInt(event.amount);
    if (n <= 0n) continue;
    const src = get(event.source, event.kind === 'wrap' ? SOL.mint : event.asset.mint);
    const dst = get(event.target, event.kind === 'unwrap' ? SOL.mint : event.asset.mint);
    if (src === dst) continue;
    if (src.total !== undefined && src.total < n) src.total = undefined;
    // Any debit can spend up to the full traced balance, but must spend at
    // least the amount that the other funds in the account cannot cover.
    let low = src.total === undefined ? 0n : max(0n, n - (src.total - src.low));
    let high = min(n, src.high);
    if (src.total !== undefined) src.total -= n;
    src.low = max(0n, src.low - n);
    if (src.total !== undefined) src.high = min(src.high, src.total);
    if (event.id === root.id) low = high = n;
    const nextActionId = inputs.get(event.id);
    if (high > 0n && (event.id !== root.id || nextActionId))
      result.push({
        event,
        nextActionId,
        mixed: low !== n,
        minAmount: String(low),
        maxAmount: String(high),
      });
    if (dst.total !== undefined) dst.total += n;
    if (!nextActionId && ['transfer', 'wrap', 'unwrap'].includes(event.kind)) {
      dst.low += low;
      dst.high += high;
    }
  }
  return result;
}

function destinations(router: Action, events: Event[]) {
  const a = router.accounts;
  const account = a.destinationTokenAccount ?? a.user_destination ?? a.userDestinationTokenAccount;
  return events.filter(
    (e) =>
      (e.kind === 'transfer' ||
        (['wrap', 'unwrap'].includes(e.kind) && a.destinationMint === WSOL)) &&
      contains(router, e.path) &&
      (account ? e.target === account : router.swap?.output.includes(e.id)) &&
      (!a.destinationMint || e.asset.mint === a.destinationMint) &&
      (!a.programAuthority || e.targetOwner !== a.programAuthority),
  );
}

function routeInputs(route: MarketRoute, events: Event[]) {
  const { router, legs } = route;
  if (!router) {
    if (legs.length !== 1) return [];
    const { action, input } = legs[0];
    return events.filter(
      (e) =>
        e.id === input.id ||
        (action.poolSwap.fees?.includes(e.id) &&
          e.source === input.source &&
          e.asset.mint === input.asset.mint),
    );
  }
  const a = router.accounts;
  const account = a.sourceTokenAccount ?? a.user_source ?? a.userSourceTokenAccount;
  const debits = events.filter(
    (e) =>
      (e.kind === 'transfer' ||
        e.kind === 'fee' ||
        e.kind === 'unwrap' ||
        (e.kind === 'burn' &&
          legs.some(
            (l) => l.input.id === e.id && l.action.poolSwap.settlement?.kind === 'stake-withdraw',
          ))) &&
      e.source !== e.target &&
      BigInt(e.amount) > 0n &&
      contains(router, e.path) &&
      (account ? e.source === account : router.swap?.input.includes(e.id)) &&
      (!a.sourceMint || e.asset.mint === a.sourceMint) &&
      (!a.programAuthority || e.sourceOwner !== a.programAuthority),
  );
  if (!account && debits.length !== router.swap?.input.length) return [];
  return new Set(debits.map((e) => key(e.source, e.asset.mint))).size === 1 ? debits : [];
}

// Some circular Jupiter trades specify an unused boundary account. Accept the
// actual round trip only if both ends are executed pool transfers, every step
// connects, the trader owns the account and its full balance change reconciles.
function closedTrade(tx: NormalizedTransaction, route: MarketRoute, boundary: Event[]) {
  const { router, legs } = route;
  if (
    router?.program !== JUPITER ||
    router.accounts.programAuthority ||
    route.warnings.length ||
    (route.inputs.length && boundary.length) ||
    router.args.marketPlanSteps !== legs.length ||
    legs.length < 2
  )
    return;
  const first = legs[0].input,
    last = legs.at(-1)!.output,
    account = first.source;
  const a = router.accounts;
  if (
    last.target !== account ||
    first.asset.id !== last.asset.id ||
    last.asset.mint !== a.destinationMint ||
    first.sourceOwner !== a.userTransferAuthority ||
    last.targetOwner !== a.userTransferAuthority ||
    (a.sourceTokenAccount !== account && a.destinationTokenAccount !== account)
  )
    return;
  const unused =
    a.sourceTokenAccount === account ? a.destinationTokenAccount : a.sourceTokenAccount;
  if (
    tx.events.some((e) => contains(router, e.path) && (e.source === unused || e.target === unused))
  )
    return;
  if (legs.slice(1).some((leg, i) => !legs[i].onward.some((m) => m.nextActionId === leg.action.id)))
    return;
  const balance = tx.balances.find((b) => b.account === account && b.asset.id === first.asset.id);
  if (
    !balance ||
    BigInt(balance.post) - BigInt(balance.pre) !== BigInt(last.amount) - BigInt(first.amount)
  )
    return;
  if (
    tx.events.some(
      (e) =>
        e !== first &&
        e !== last &&
        e.asset.id === first.asset.id &&
        (e.source === account || e.target === account),
    )
  )
    return;
  route.inputs = [first];
  boundary.splice(0, boundary.length, last);
  route.circularSettlement = true;
}

export function marketRoutes(tx: NormalizedTransaction): MarketRoute[] {
  if (tx.failed || !tx.actions.some((a) => a.poolSwap)) return [];
  const events = [...tx.events].sort((a, b) => a.ordinal - b.ordinal);
  const byId = new Map(events.map((e) => [e.id, e]));
  const inputs = new Map<string, string>();
  const legs: MarketLeg[] = [];
  for (const action of tx.actions) {
    if (!action.poolSwap) continue;
    const input = byId.get(action.poolSwap.input),
      output = byId.get(action.poolSwap.output);
    if (!input || !output || input.asset.mint === output.asset.mint) continue;
    inputs.set(input.id, action.id);
    legs.push({
      action: { ...action, poolSwap: action.poolSwap },
      input,
      output,
      onward: [],
      receipts: [],
    });
  }
  // Some venues pay out before taking the input. Sort by the first executed movement.
  const first = (l: MarketLeg) => Math.min(l.input.ordinal, l.output.ordinal);
  legs.sort((a, b) => first(a) - first(b));
  const swaps = tx.actions.filter((a) => {
    if (a.kind !== 'swap' || a.poolSwap) return false;
    // Older parsers called some Anchor event CPIs swaps because of their names.
    // A nested self-call with no token movement is not an additional venue.
    const selfCall = legs.some(
      ({ action }) =>
        action.program === a.program && action.path !== a.path && contains(action, a.path),
    );
    return !selfCall || events.some((e) => e.kind === 'transfer' && contains(a, e.path));
  });
  const groups = new Map<string, MarketRoute>();
  for (const leg of legs) {
    leg.onward = movements(tx, events, leg.output, inputs);
    const parents = swaps.filter((a) => contains(a, leg.action.path));
    const router =
      parents.find((a) => a.program === JUPITER) ??
      parents.find((a) => !parents.some((b) => a !== b && contains(b, a.path)));
    const id = router?.id ?? leg.action.id;
    const route: MarketRoute = groups.get(id) ?? {
      router,
      legs: [],
      inputs: [],
      receipts: [],
      warnings: [],
    };
    route.legs.push(leg);
    groups.set(id, route);
  }
  // Join linked standalone legs without inventing a named router or joining
  // neighbouring invocations of a known aggregator.
  for (const leg of legs) {
    const route = [...groups.values()].find((g) => g.legs.includes(leg))!;
    if (route.router) continue;
    for (const { nextActionId } of leg.onward) {
      if (!nextActionId) continue;
      const next = [...groups.entries()].find(([, g]) =>
        g.legs.some((l) => l.action.id === nextActionId),
      );
      if (!next || next[1] === route || next[1].router) continue;
      route.legs.push(...next[1].legs);
      groups.delete(next[0]);
    }
  }
  for (const route of groups.values()) {
    route.legs.sort((a, b) => first(a) - first(b));
    route.inputs = routeInputs(route, events);
    const { router } = route;
    const expected = Number(router?.args.marketPlanSteps);
    const decoded = new Set(route.legs.map((l) => l.action.path)).size;
    if (expected > decoded)
      route.warnings.push(
        'Verified pools for ' +
          decoded +
          ' of ' +
          expected +
          ' planned route steps. Other venues could not be verified.',
      );
    if (router) {
      const calls = router.args.marketCalls as Record<string, string> | undefined;
      for (const a of swaps) {
        if (
          a === router ||
          calls?.[a.path] ||
          !contains(router, a.path) ||
          route.legs.some((l) => contains(a, l.action.path))
        )
          continue;
        route.warnings.push(a.protocol + ' · instruction ' + a.path + ' has no verified pool.');
      }
      for (const [path, program] of Object.entries(calls ?? {})) {
        if (route.legs.some((l) => l.action.path === path)) continue;
        const reason = nonPoolReason(program);
        if (reason) {
          route.warnings.push('Instruction ' + path + ' · ' + reason);
          continue;
        }
        const known = tx.actions.find((a) => a.path === path && a.program === program)?.protocol;
        route.warnings.push(
          (known ? known + ' · ' : '') +
            'Instruction ' +
            path +
            ' moved multiple assets. Pool unverified. Program ' +
            program,
        );
      }
    }
    // A DLMM host rebate can return to the trading account even on a circular
    // route. Keep that transfer in the fee breakdown, outside swap proceeds.
    const fees = new Set(route.legs.map((l) => l.action.poolSwap.hostRebate));
    const boundary = router ? destinations(router, events).filter((e) => !fees.has(e.id)) : [];
    closedTrade(tx, route, boundary);
    const explicit =
      router &&
      (router.program === JUPITER ||
        router.accounts.user_destination ||
        router.swap?.output.length);
    for (const leg of route.legs) {
      const feedsPool = leg.onward.some((m) =>
        route.legs.some((l) => l.action.id === m.nextActionId),
      );
      leg.receipts = explicit
        ? boundary.filter(
            (e) => e.id === leg.output.id || leg.onward.some((m) => m.event.id === e.id),
          )
        : feedsPool
          ? []
          : [leg.output];
    }
    // Carry reachable destinations backwards, without converting token units or
    // treating the full downstream receipt as this branch's contribution.
    for (const leg of [...route.legs].reverse()) {
      const linked = new Set(leg.onward.map((m) => m.nextActionId));
      const children = route.legs.filter((l) => linked.has(l.action.id));
      leg.receipts = [...new Set([...leg.receipts, ...children.flatMap((l) => l.receipts)])];
    }
    route.receipts = [...new Set([...boundary, ...route.legs.flatMap((l) => l.receipts)])].sort(
      (a, b) => a.ordinal - b.ordinal,
    );
    // A temporary WSOL account may be owned by a router. Follow the actual SOL
    // recipient only when the whole principal was demonstrably unwrapped to it.
    route.receipts = route.receipts.map((receipt) => {
      if (receipt.asset.mint !== WSOL) return receipt;
      const unwrap = movements(tx, events, receipt, inputs).find(
        (m) => m.event.kind === 'unwrap' && !m.mixed && m.event.amount === receipt.amount,
      );
      if (!unwrap || unwrap.event.target === receipt.targetOwner) return receipt;
      for (const leg of route.legs)
        leg.receipts = leg.receipts.map((e) => (e === receipt ? unwrap.event : e));
      return unwrap.event;
    });
    if (!route.receipts.length)
      route.warnings.push('The final recipient could not be verified for this route.');
    else if (route.receipts.some((e) => !route.legs.some((l) => l.receipts.includes(e))))
      route.warnings.push(
        'The route destination received funds, but a continuous link from a verified pool is missing.',
      );
  }
  return [...groups.values()].sort((a, b) => first(a.legs[0]) - first(b.legs[0]));
}

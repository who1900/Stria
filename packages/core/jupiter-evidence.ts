import bs58 from 'bs58';
import schema from './jupiter-schema.json' with { type: 'json' };
import { exactFields, isAnchorEvent } from './idl.js';
import type { NormalizedTransaction } from './types.js';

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

// Scope by call depth, not just signature. The event's "amm" field is the
// invoked program. It cannot establish which of that program's pools was used.
export function verifyJupiter(tx: NormalizedTransaction, raw: any) {
  if (tx.failed) return;
  const routers = tx.actions.filter((a) => a.program === schema.program && a.args.marketPlanSteps);
  if (!routers.length) return;
  const msg = raw.transaction.message,
    loaded = raw.meta.loadedAddresses;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(...(loaded?.writable ?? []), ...(loaded?.readonly ?? []));
  const key = (k: number | string): string => (typeof k === 'number' ? keys[k] : k);
  const program = (ix: any) => key(ix.programId ?? ix.programIdIndex);
  for (const router of routers) {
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
    try {
      const args = exactFields(bytes.subarray(8), schema.types, spec.args);
      const plan = args.route_plan;
      if (!plan?.length || plan.length !== router.args.marketPlanSteps) continue;
      // Older generic IDLs stop at unknown enum variants. Replace their partial
      // parameters only on an exact decode, preserving event IDs and attribution.
      router.args = {
        marketCalls: router.args.marketCalls,
        marketPlanSteps: plan.length,
        ...args,
        jupiterSchema: schema.sha256,
      };
      router.instruction = spec.name;
      router.source = schema.source;
      tx.warnings = tx.warnings.filter(
        (w) =>
          !w.startsWith('Jupiter ' + router.path + ': Unknown enum') &&
          !w.startsWith('Jupiter ' + router.path + ': Truncated instruction'),
      );
      const depth = at < 0 ? 1 : ix.stackHeight;
      if (!depth) continue;
      const reports: { fill: Fill; path: string; index: number; position: number }[] = [];
      const stages: { action: typeof router; position: number }[] = [];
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
          if (stages.length !== reports.length + batch.length) {
            complete = false;
            break;
          }
          batch.forEach((fill, index) => reports.push({ fill, index, path, position: j }));
        } else {
          for (const action of tx.actions)
            if (action.poolSwap && action.path === path && action.program === program(child))
              stages.push({ action, position: j });
        }
      }
      if (!complete || reports.length !== plan.length || stages.length !== plan.length) continue;
      if (
        stages.some(
          ({ action, position }, i) =>
            reports[i].position <= position || reports[i].fill.amm !== action.program,
        )
      )
        continue;
      stages.forEach(({ action }, i) => {
        const { fill, path, index } = reports[i];
        action.poolSwap!.jupiterEvent = {
          path,
          index,
          variant: plan[i].swap.variant,
          inputMint: fill.input_mint,
          outputMint: fill.output_mint,
          inputAmount: fill.input_amount,
          outputAmount: fill.output_amount,
        };
      });
    } catch (error) {
      const warning =
        'Jupiter ' +
        router.path +
        ' · Cannot verify the full plan or execution event against the pinned IDL (' +
        (error as Error).message +
        ').';
      if (!tx.warnings.includes(warning)) tx.warnings.push(warning);
    }
  }
}

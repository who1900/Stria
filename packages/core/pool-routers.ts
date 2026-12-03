import bs58 from 'bs58';
import { OKX_ROUTER } from './okx-swap.js';
import { lending } from './protocol-settlements.js';
import type { NormalizedTransaction } from './types.js';

export const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
export const isRouterProgram = (program: string) => program === JUPITER || program === OKX_ROUTER;

// Read the fixed accounts and route-plan length without interpreting the variable
// swap enum. New venue variants can otherwise prevent decoding the enclosing route.
const v1 =
  'https://github.com/jup-ag/jupiter-amm-implementation/blob/main/jupiter/idls/jupiter_aggregator.json';
const v2 =
  'https://github.com/sevenlabs-hq/carbon/tree/main/decoders/jupiter-swap-decoder/src/instructions';
const instructions = new Map([
  ['e517cb977ae3ad2a', 'route'],
  ['96564774a75d0e68', 'route_with_token_ledger'],
  ['d033ef977b2bed5c', 'exact_out_route'],
  ['c1209b3341d69c81', 'shared_accounts_route'],
  ['e6798f50779f6aaa', 'shared_accounts_route_with_token_ledger'],
  ['b0d169a89a7d453e', 'shared_accounts_exact_out_route'],
  ['bb64facc31c4af14', 'route_v2'],
  ['9d8ab85215f4f324', 'exact_out_route_v2'],
  ['d19853937cfed8e9', 'shared_accounts_route_v2'],
  ['3560e5cad8bbfa18', 'shared_accounts_exact_out_route_v2'],
  // Attested routes retain the V2 account prefix and plan-length offset.
  ['a0752c34dc4d5140', 'route_with_attestation'],
  ['252ef97ec9a238ca', 'shared_accounts_route_with_attestation'],
]);

export function decodePoolRouters(tx: NormalizedTransaction, raw: any) {
  if (tx.failed) return;
  const message = raw.transaction.message;
  const keys = message.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof message.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  const key = (k: string | number): string => (typeof k === 'number' ? keys[k] : k);
  for (const { index, instructions: inner } of raw.meta.innerInstructions ?? []) {
    for (let i = -1; i < inner.length; i++) {
      const ix = i < 0 ? message.instructions[index] : inner[i];
      if (!ix || key(ix.programId ?? ix.programIdIndex) !== JUPITER || !ix.data) continue;
      const bytes = bs58.decode(ix.data);
      const tag = Array.from(bytes.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
      const name = instructions.get(tag);
      if (!name) continue;
      const modern = name.endsWith('_v2') || name.endsWith('_with_attestation'),
        shared = name.startsWith('shared_');
      // V2 places two u64 amounts and three u16 fee/slippage fields before the vector.
      const countOffset = 8 + Number(shared) + (modern ? 22 : 0);
      if (bytes.length < countOffset + 4) continue;
      const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
        countOffset,
        true,
      );
      if (count < 1 || count > bytes.length - countOffset - 4) continue;
      const a = ix.accounts.map(key);
      const offset = modern ? 0 : 1;
      const accounts: Record<string, string> = shared
        ? {
            programAuthority: a[offset],
            userTransferAuthority: a[offset + 1],
            sourceTokenAccount: a[offset + 2],
            programSourceTokenAccount: a[offset + 3],
            programDestinationTokenAccount: a[offset + 4],
            destinationTokenAccount: a[offset + 5],
            sourceMint: a[offset + 6],
            destinationMint: a[offset + 7],
          }
        : {
            userTransferAuthority: a[offset],
            sourceTokenAccount: a[offset + 1],
            ...(modern
              ? { sourceMint: a[3] }
              : name.startsWith('exact_out')
                ? { sourceMint: a[5] }
                : {}),
            userDestinationTokenAccount: a[offset + 2],
            destinationTokenAccount:
              a[modern ? 7 : 4] === JUPITER ? a[offset + 2] : a[modern ? 7 : 4],
            destinationMint: a[modern ? 4 : name.startsWith('exact_out') ? 6 : 5],
          };
      if (Object.values(accounts).some((x) => !x || x === JUPITER)) continue;
      const path = i < 0 ? String(index) : index + '.' + i;
      let innerEnd: number | undefined;
      if (i >= 0) {
        if (ix.stackHeight == null) continue;
        let end = i + 1;
        while (end < inner.length && inner[end].stackHeight > ix.stackHeight) end++;
        if (end < inner.length && inner[end].stackHeight == null) continue;
        innerEnd = end;
      }
      let action = tx.actions.find((a) => a.path === path && a.program === JUPITER);
      if (!action) {
        // A route boundary is evidence for presentation, not an additional
        // accounting conversion. Existing swap allocations must stay unchanged.
        action = {
          id: tx.signature + ':action:' + path,
          signature: tx.signature,
          path,
          program: JUPITER,
          protocol: 'Jupiter',
          instruction: name,
          kind: 'swap',
          accounts: {},
          args: {},
          eventIds: [],
          source: modern ? v2 : v1,
        };
        tx.actions.push(action);
      }
      Object.assign(action.accounts, accounts);
      action.args.marketPlanSteps = count;
      if (innerEnd !== undefined) action.innerEnd = innerEnd;
      // Preserve the executed program identity even when a venue's pool layout is
      // unknown. Lending redemptions burn the input shares instead of transferring them.
      // This observes the invocation; it does not infer a pool or a fill.
      const calls: Record<string, string> = {};
      const depth = i < 0 ? 1 : ix.stackHeight;
      for (let j = i + 1; j < (innerEnd ?? inner.length); j++) {
        const child = inner[j];
        if (child.stackHeight !== depth + 1) continue;
        let end = j + 1;
        while (end < inner.length && inner[end].stackHeight > child.stackHeight) end++;
        if (end === j + 1 || (end < inner.length && inner[end].stackHeight == null)) continue;
        const program = key(child.programId ?? child.programIdIndex);
        const mints = new Set(
          tx.events
            .filter((e) => {
              if (
                (e.kind !== 'transfer' && !(program === lending && e.kind === 'burn')) ||
                BigInt(e.amount) <= 0n
              )
                return false;
              const [top, n] = e.path.split('.');
              return top === String(index) && Number(n) > j && Number(n) < end;
            })
            .map((e) => e.asset.mint),
        );
        if (mints.size >= 2) calls[index + '.' + j] = program;
      }
      action.args.marketCalls = calls;
    }
  }
}

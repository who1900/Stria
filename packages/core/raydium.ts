import bs58 from 'bs58';
import { TOKEN, TOKEN22, type Action, type NormalizedTransaction } from './types.js';

export const raydiumAmm = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const cpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const clmm = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
export const raydiumPrograms = new Set([raydiumAmm, cpmm, clmm]);
const ammInstructions = new Map([
  [9, 'swap_base_in'],
  [11, 'swap_base_out'],
  [16, 'swap_base_in_v2'],
  [17, 'swap_base_out_v2'],
]);

export function hasRaydium(tx: NormalizedTransaction) {
  if (tx.failed) return false;
  return tx.instructionPrograms
    ? tx.instructionPrograms.some((p) => raydiumPrograms.has(p))
    : tx.actions.some((a) => raydiumPrograms.has(a.program)) ||
        tx.balances.some((b) => raydiumPrograms.has(b.account));
}

// AMM v4 is not Anchor. Its legacy order-book layout has an optional target-orders
// account before the vaults. V2 drops the order book entirely.
export function raydiumAmmAction(
  signature: string,
  path: string,
  data: string,
  accounts: string[],
): Action | undefined {
  const bytes = bs58.decode(data),
    count = accounts.length;
  if (bytes.length !== 17 || accounts[0] !== TOKEN) return;
  const name = ammInstructions.get(bytes[0]);
  if (!name) return;
  const v2 = bytes[0] >= 16;
  if (v2 ? count !== 8 : count !== 17 && count !== 18) return;
  const vault = v2 ? 3 : count - 13;
  return {
    id: signature + ':action:' + path,
    signature,
    path,
    program: raydiumAmm,
    protocol: 'Raydium AMM v4',
    instruction: name,
    kind: 'swap',
    accounts: {
      pool_state: accounts[1],
      vault_a: accounts[vault],
      vault_b: accounts[vault + 1],
      user_source: accounts[count - 3],
      user_destination: accounts[count - 2],
      user: accounts[count - 1],
    },
    args: {},
    eventIds: [],
    source: 'https://github.com/raydium-io/raydium-amm/blob/master/program/src/instruction.rs',
  };
}

// Reuse the existing decoded Anchor IDL accounts. No vault, authority, ticker,
// or other DEX invocation in the transaction substitutes for the pool account.
function matchLeg(action: Action, events: NormalizedTransaction['events']) {
  const a = action.accounts;
  if (!a.pool_state) return;
  const amm = action.program === raydiumAmm;
  if (
    !amm &&
    !(
      action.program === cpmm ? ['swap_base_input', 'swap_base_output'] : ['swap', 'swap_v2']
    ).includes(action.instruction)
  )
    return;
  const input = events.filter(
    (e) =>
      e.source === (amm ? a.user_source : a.input_token_account) &&
      (amm ? [a.vault_a, a.vault_b].includes(e.target) : e.target === a.input_vault),
  );
  const output = events.filter(
    (e) =>
      e.target === (amm ? a.user_destination : a.output_token_account) &&
      (amm ? [a.vault_a, a.vault_b].includes(e.source) : e.source === a.output_vault),
  );
  if (input.length !== 1 || output.length !== 1) return;
  const [sold] = input,
    [received] = output;
  if (
    sold.target === received.source ||
    sold.asset.mint === received.asset.mint ||
    BigInt(sold.amount) <= 0n ||
    BigInt(received.amount) <= 0n
  )
    return;
  const inputMint = a.input_token_mint ?? a.input_vault_mint;
  const outputMint = a.output_token_mint ?? a.output_vault_mint;
  if (
    (inputMint && inputMint !== sold.asset.mint) ||
    (outputMint && outputMint !== received.asset.mint)
  )
    return;
  action.poolSwap = { pool: a.pool_state, input: sold.id, output: received.id };
}

// Match only the token transfers executed by this invocation. In routed trades the
// same vault can appear several times. Never reassign actionId or the router's swap.
export function decodePoolSwaps(tx: NormalizedTransaction, raw: any) {
  if (tx.poolDecoderVersion || !hasRaydium(tx)) return;
  const msg = raw.transaction.message;
  const keys = msg.accountKeys.map((key: any) => key.pubkey ?? key);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  const program = (ix: any): string => ix.programId ?? keys[ix.programIdIndex];
  const tokenEvents = new Map(
    tx.events
      .filter((e) => e.kind === 'transfer' && (e.program === TOKEN || e.program === TOKEN22))
      .map((e) => [e.path, e]),
  );
  const actions = new Map(tx.actions.map((a) => [a.path, a]));
  for (const group of raw.meta.innerInstructions ?? []) {
    const { index, instructions } = group;
    for (let j = -1; j < instructions.length; j++) {
      const ix = j < 0 ? msg.instructions[index] : instructions[j];
      if (!raydiumPrograms.has(program(ix))) continue;
      const depth = j < 0 ? 1 : ix.stackHeight;
      if (depth == null) continue;
      const path = j < 0 ? String(index) : index + '.' + j;
      let action = actions.get(path);
      const accounts = (ix.accounts ?? []).map((v: number | string) =>
        typeof v === 'number' ? keys[v] : v,
      );
      if (program(ix) === raydiumAmm && !action?.accounts.pool_state && ix.data) {
        // Older snapshots omitted AMM pool/vault accounts and did not decode V2.
        const decoded = raydiumAmmAction(tx.signature, path, ix.data, accounts);
        if (!decoded) continue;
        if (action) action.accounts = decoded.accounts;
        else {
          action = decoded;
          tx.actions.push(action);
        }
      }
      if (!action || action.kind !== 'swap' || action.program !== program(ix)) continue;
      const poolIndex = action.program === raydiumAmm ? 1 : action.program === cpmm ? 3 : 2;
      if (action.accounts.pool_state !== accounts[poolIndex]) continue;
      const events = [];
      for (let k = j + 1; k < instructions.length; k++) {
        const height = instructions[k].stackHeight;
        if (height == null || height <= depth) break;
        const event = tokenEvents.get(index + '.' + k);
        if (height === depth + 1 && event && event.program === program(instructions[k]))
          events.push(event);
      }
      matchLeg(action, events);
    }
  }
  tx.poolDecoderVersion = 1;
}

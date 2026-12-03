import { officialClmm, officialClmmSources } from './official-clmm.js';
import { bindAccounts, type Leg, type Layout } from './pool-layout.js';
import { whaleLayout, whaleProgram } from './whale.js';
import { flintLayout, flintProgram } from './flint.js';
import { extraLayout, extraVenues, orcaV2 } from './extra-venues.js';
import { invocationRecords, orderedCalls, type Call } from './invocation-records.js';
import {
  isProtocolSettlement,
  isHyloRouter,
  protocolSettlement,
  type SettlementCall,
} from './protocol-settlements.js';
import bs58 from 'bs58';
import { decodeSanctum, isSanctum } from './sanctum.js';
import { decodeRfq, isRfq } from './rfq.js';
import { propLayout, propVenues } from './prop-markets.js';
import { otherLayout, otherVenues } from './other-markets.js';
import {
  instructionKey,
  SYSTEM,
  TOKEN,
  TOKEN22,
  WSOL,
  type Action,
  type Event,
  type NormalizedTransaction,
} from './types.js';
import { decodePoolRouters, isRouterProgram } from './pool-routers.js';

const amm = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const cpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const clmm = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const launch = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj';
const orca = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const dlmm = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const damm = 'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB';
const dynamicVault = '24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi';
const damm2 = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
const dbc = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
const pump = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const curve = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const bison = 'BiSoNHVpsVZW2F7rx2eQ59yQwKxzU5NvBcmKshCSUypi';
const pancake = 'HpNfyc2Saw7RKkQd8nEL4khUcuPhQ7WwY1B2qjx8jxFq';
const byreal = 'REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2';
const goon = 'goonuddtQRrWqqn5nFyczVKaie28f3kDkHWkHtURSLE';
const quantum = 'QuaNtZsgYRe5Z9Bk4LZ4cTD9tbkVoyCNf1R2BN9bBDv';
const solfi = 'SV2EYYJyRz2YhfXwXnhNAevDEui5Q6yrfyo13WtupPF';
const fusion = 'fUSioN9YKKSa3CUC2YUc4tPkHJ5Y6XW1yz8y6F7qWz9';
const dlmmPro = 'dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n';
// Observed vault layouts. Verify both authorities and the encoded debit, but
// keep the pool mapping explicitly inferred without a protocol schema.
const empirical = new Set([bison, goon, quantum, solfi]);
const saber = 'SSwpkEEcbUqx4vtoEByFjSkhKdCT862DNVb52nZg1UZ';
const gh = 'https://github.com/';
const venues = new Map<string, [string, string]>([
  [whaleProgram, ['WhaleStreet', '']],
  [flintProgram, ['Flint', '']],
  ...extraVenues,
  ...propVenues,
  ...otherVenues,
  [bison, ['BisonFi', '']],
  [pancake, ['PancakeSwap CLMM', officialClmmSources.get(pancake)!]],
  [byreal, ['Byreal', officialClmmSources.get(byreal)!]],
  [goon, ['GoonFi V2', '']],
  [quantum, ['Quantum', '']],
  [solfi, ['SolFi V2', '']],
  [fusion, ['DefiTuna Fusion', officialClmmSources.get(fusion)!]],
  [dlmmPro, ['Meteora DLMM Pro', 'MeteoraAg/dlmm-pro-sdk/blob/main/commons/idls/dlmm_pro.json']],
  [amm, ['Raydium AMM v4', 'raydium-io/raydium-amm/blob/master/program/src/instruction.rs']],
  [cpmm, ['Raydium CPMM', 'raydium-io/raydium-idl/tree/master/raydium_cpmm']],
  [clmm, ['Raydium CLMM', 'raydium-io/raydium-idl/tree/master/raydium_clmm']],
  [
    launch,
    [
      'Raydium LaunchLab',
      'raydium-io/raydium-idl/blob/master/raydium_launchpad/raydium_launchpad.json',
    ],
  ],
  [orca, ['Orca', 'orca-so/whirlpools/tree/main/programs/whirlpool/src/instructions']],
  [dlmm, ['Meteora', 'MeteoraAg/dlmm-sdk/blob/main/idls/dlmm.json']],
  [damm, ['Meteora DAMM v1', 'MeteoraAg/damm-v1-sdk/blob/main/ts-client/src/amm/idl.json']],
  [damm2, ['Meteora DAMM v2', 'MeteoraAg/damm-v2-sdk/blob/main/src/idl/cp_amm.json']],
  [
    dbc,
    [
      'Meteora DBC',
      'MeteoraAg/dynamic-bonding-curve-sdk/blob/main/packages/dynamic-bonding-curve/src/idl/dynamic-bonding-curve/idl.json',
    ],
  ],
  [pump, ['Pump AMM', 'pump-fun/pump-public-docs/blob/main/idl/pump_amm.json']],
  [curve, ['Pump.fun', 'pump-fun/pump-public-docs/blob/main/idl/pump.json']],
  [
    saber,
    ['Saber StableSwap', 'saber-hq/stable-swap/blob/master/stable-swap-client/src/instruction.rs'],
  ],
]);
export const poolDecoderVersion = 13;
const lateLayout = (program: string) =>
  officialClmmSources.has(program) ||
  propVenues.has(program) ||
  otherVenues.has(program) ||
  extraVenues.has(program) ||
  program === whaleProgram ||
  program === flintProgram;
export const isPoolProgram = (program: string) => venues.has(program);
export function needsPoolSwaps(tx: NormalizedTransaction) {
  if ((tx.poolDecoderVersion ?? 0) >= poolDecoderVersion) return false;
  // A nonce advance can survive transaction failure. Old snapshots did not
  // retain system instruction types, so inspect the selected transaction.
  if (
    tx.instructionPrograms?.includes(SYSTEM) ||
    (!tx.instructionPrograms && tx.balances.some((b) => b.account === SYSTEM))
  )
    return true;
  if (tx.failed) return false;
  if (tx.warnings.some((w) => /^Unexplained .+ delta /.test(w))) return true;
  const relevant = (id: string) =>
    isPoolProgram(id) ||
    isRouterProgram(id) ||
    isSanctum(id) ||
    isRfq(id) ||
    isProtocolSettlement(id);
  return (
    tx.instructionPrograms?.some(relevant) ??
    (tx.actions.some((a) => relevant(a.program)) || tx.balances.some((b) => relevant(b.account)))
  );
}

// Anchor global discriminators. Only the instruction variants explicitly matched
// below have these account positions. Historical snapshots may lack the IDL action.
const tags: Record<string, string> = {
  f8c69e91e17587c8: 'swap',
  '414b3f4ceb5b5b88': 'swap2',
  '2b04ed0b1ac91e62': 'swap_v2',
  fa49652126cf4bb8: 'swap_exact_out',
  '2bd7f784893cf351': 'swap_exact_out2',
  '38ade6d0ade49ccd': 'swap_with_price_impact',
  '4a62c0d6b1334b33': 'swap_with_price_impact2',
  b75d992818e6c297: 'swap2_with_transfer_hook',
  '8fbe5adac41e33de': 'swap_base_input',
  '37d96256a34ab4ad': 'swap_base_output',
  c360ed6c44a2dbe6: 'two_hop_swap',
  ba8fd11dfe02c275: 'two_hop_swap_v2',
  '66063d1201daebea': 'buy',
  b817ee6167c5d33d: 'buy_v2',
  c62e1552b4d9e870: 'buy_exact_quote_in',
  c2ab1c46684d5b2f: 'buy_exact_quote_in_v2',
  '33e685a4017f83ad': 'sell',
  '5df6823ce7e940b2': 'sell_v2',
  '38fc74089edfcd5f': 'buy_exact_sol_in',
  '07051dc4f5176550': 'buy_v3',
  e1f7501ed5b38488: 'buy_exact_quote_in_v3',
  '1c92de7726c469d5': 'sell_v3',
  faea0d7bd59c13ec: 'buy_exact_in',
  '18d3742869039938': 'buy_exact_out',
  '9527de9bd37c981a': 'sell_exact_in',
  '5fc8472208090ba6': 'sell_exact_out',
};
const ammNames: Record<number, string> = {
  9: 'swap_base_in',
  11: 'swap_base_out',
  16: 'swap_base_in_v2',
  17: 'swap_base_out_v2',
};

// Each leg lists the allowed directions, binding both vaults and both user
// accounts. A reserve pair in one parameter order can trade in either direction.
function layout(program: string, data: string, a: string[]): Layout | undefined {
  const bytes = bs58.decode(data),
    n = a.length;
  if (officialClmmSources.has(program)) return officialClmm(program, bytes, a);
  if (program === whaleProgram) return whaleLayout(bytes, a);
  if (program === flintProgram) return flintLayout(bytes, a);
  if (extraVenues.has(program)) return extraLayout(program, bytes, a);
  if (propVenues.has(program)) return propLayout(program, bytes, a);
  if (otherVenues.has(program)) return otherLayout(program, bytes, a);
  const leg = bindAccounts(a);
  const either = (
    pool: number,
    source: number,
    v1: number,
    v2: number,
    target: number,
    m1?: number,
    m2?: number,
  ) => [leg(pool, source, v1, v2, target, m1, m2), leg(pool, source, v2, v1, target, m2, m1)];
  // Observed BisonFi settlement layouts. Require the same authority on both vault balances below.
  if (
    program === bison &&
    n >= 10 &&
    ((bytes[0] === 2 && [18, 19].includes(bytes.length)) ||
      (bytes[0] === 7 && bytes.length === 19)) &&
    bytes[17] <= 1
  )
    return {
      instruction: 'swap',
      user: a[0],
      legs: [[bytes[17] ? leg(1, 5, 3, 2, 4) : leg(1, 4, 2, 3, 5)]],
    };
  if (program === goon && bytes[0] === 1 && bytes.length === 19 && bytes[1] <= 1)
    return {
      instruction: 'swap',
      user: a[0],
      legs: [[bytes[1] ? leg(1, 3, 5, 4, 2) : leg(1, 2, 4, 5, 3)]],
    };
  if (program === quantum && bytes[0] === 7 && [18, 19].includes(bytes.length) && bytes[17] <= 1)
    return {
      instruction: 'swap',
      user: a[0],
      legs: [[bytes[17] ? leg(3, 2, 5, 4, 1) : leg(3, 1, 4, 5, 2)]],
    };
  if (program === solfi && bytes[0] === 7 && bytes.length === 25)
    return { instruction: 'swap', user: a[0], legs: [[leg(1, 6, 4, 5, 7), leg(1, 7, 5, 4, 6)]] };
  if (program === amm) {
    const instruction = ammNames[bytes[0]],
      v2 = bytes[0] >= 16;
    if (
      !instruction ||
      bytes.length !== 17 ||
      a[0] !== TOKEN ||
      (v2 ? n !== 8 : n !== 17 && n !== 18)
    )
      return;
    const v = v2 ? 3 : n - 13;
    return { instruction, user: a[n - 1], legs: [either(1, n - 3, v, v + 1, n - 2)] };
  }
  if (program === saber) {
    if (bytes.length !== 17 || bytes[0] !== 1 || n !== 9 || a[8] !== TOKEN) return;
    return {
      instruction: 'swap',
      user: a[2],
      legs: [[leg(0, 3, 4, 5, 6)]],
      feeTargets: [a[7]],
    };
  }
  const tag = Array.from(bytes.slice(0, 8), (v) => v.toString(16).padStart(2, '0')).join('');
  const instruction = tags[tag];
  if (!instruction) return;
  if (program === dlmmPro && instruction === 'swap')
    return { instruction, user: a[11], legs: [either(0, 5, 3, 4, 6, 8, 9)], feeTargets: [a[7]] };
  if (program === cpmm && ['swap_base_input', 'swap_base_output'].includes(instruction))
    return { instruction, user: a[0], legs: [[leg(3, 4, 6, 7, 5, 10, 11)]] };
  if (program === clmm && ['swap', 'swap_v2'].includes(instruction))
    return {
      instruction,
      user: a[0],
      legs: [[instruction === 'swap' ? leg(2, 3, 5, 6, 4) : leg(2, 3, 5, 6, 4, 11, 12)]],
    };
  if (
    program === launch &&
    ['buy_exact_in', 'buy_exact_out', 'sell_exact_in', 'sell_exact_out'].includes(instruction)
  )
    return {
      instruction,
      user: a[0],
      legs: [
        [instruction.startsWith('buy') ? leg(4, 6, 8, 7, 5, 10, 9) : leg(4, 5, 7, 8, 6, 9, 10)],
      ],
    };
  if (
    program === dlmm &&
    [
      'swap',
      'swap2',
      'swap_exact_out',
      'swap_exact_out2',
      'swap_with_price_impact',
      'swap_with_price_impact2',
    ].includes(instruction)
  )
    return { instruction, user: a[10], legs: [either(0, 4, 2, 3, 5, 6, 7)], feeTargets: [a[9]] };
  if (program === damm && instruction === 'swap' && a[13] === dynamicVault)
    return { instruction, user: a[12], legs: [either(0, 1, 5, 6, 2)], feeTargets: [a[11]] };
  if (program === damm2 && ['swap', 'swap2'].includes(instruction))
    return { instruction, user: a[8], legs: [either(1, 2, 4, 5, 3, 6, 7)], feeTargets: [a[11]] };
  if (program === dbc && ['swap', 'swap2', 'swap2_with_transfer_hook'].includes(instruction))
    return { instruction, user: a[9], legs: [either(2, 3, 5, 6, 4, 7, 8)], feeTargets: [a[12]] };
  if (
    program === curve &&
    /^(buy|buy_exact_sol_in|sell|(buy|buy_exact_quote_in|sell)_v[23])$/.test(instruction)
  ) {
    const v2 = instruction.endsWith('_v2'),
      v3 = instruction.endsWith('_v3');
    const pool = v3 ? 5 : v2 ? 10 : 3,
      user = v3 ? 8 : v2 ? 13 : 6,
      baseUser = v3 ? 9 : v2 ? 14 : 5;
    const base = a[v2 || v3 ? 1 : 2],
      quote = v2 || v3 ? a[2] : WSOL;
    const native = quote === WSOL || quote === SYSTEM;
    const qUser = native ? user : baseUser + 1,
      qVault = native ? pool : pool + 2;
    const buy = instruction.startsWith('buy');
    const fill = buy
      ? leg(pool, qUser, qVault, pool + 1, baseUser)
      : leg(pool, baseUser, pool + 1, qVault, qUser);
    fill.inputMint = buy ? (native ? 'SOL' : quote) : base;
    fill.outputMint = buy ? base : native ? 'SOL' : quote;
    return {
      instruction,
      user: a[user],
      legs: [[fill]],
      feeTargets: v3
        ? [a[13]]
        : v2
          ? [a[6], a[7], a[8], a[9], a[16], a[17]]
          : [a[1], a[buy ? 9 : 8]],
    };
  }
  if (
    program === pump &&
    ['buy', 'buy_exact_quote_in', 'sell', 'buy_v2', 'buy_exact_quote_in_v2', 'sell_v2'].includes(
      instruction,
    )
  )
    return {
      instruction,
      user: a[1],
      legs: [[instruction.startsWith('buy') ? leg(0, 6, 8, 7, 5, 4, 3) : leg(0, 5, 7, 8, 6, 3, 4)]],
      feeTargets: instruction.endsWith('_v2') ? [a[14]] : [a[10], a[17]],
    };
  if (program === orca) {
    if (instruction === 'swap')
      return { instruction, user: a[1], legs: [[leg(2, 3, 4, 6, 5), leg(2, 5, 6, 4, 3)]] };
    if (instruction === 'swap_v2')
      return {
        instruction,
        user: a[3],
        legs: [[leg(4, 7, 8, 10, 9, 5, 6), leg(4, 9, 10, 8, 7, 6, 5)]],
      };
    if (instruction === 'two_hop_swap')
      return {
        instruction,
        user: a[1],
        legs: [
          [leg(2, 4, 5, 7, 6), leg(2, 6, 7, 5, 4)],
          [leg(3, 8, 9, 11, 10), leg(3, 10, 11, 9, 8)],
        ],
      };
    // V2 transfers the intermediate mint directly between the two pool vaults.
    if (instruction === 'two_hop_swap_v2')
      return {
        instruction,
        user: a[14],
        legs: [[leg(0, 8, 9, 10, 11, 2, 3)], [leg(1, 10, 11, 12, 13, 3, 4)]],
      };
  }
}

function makeAction(signature: string, path: string, program: string, l: Layout): Action {
  const [protocol, source] = venues.get(program)!;
  const leg = l.legs[0][0];
  return {
    id: signature + ':action:' + path,
    signature,
    path,
    program,
    protocol,
    kind: 'swap',
    instruction: l.instruction,
    accounts: {
      pool_state: leg.pool,
      user: l.user,
      user_source: leg.source,
      user_destination: leg.target,
      vault_a: leg.into,
      vault_b: leg.out,
    },
    args: l.args ?? {},
    eventIds: [],
    source:
      l.source ??
      (source
        ? source.startsWith('https://')
          ? source
          : gh + source
        : 'https://solscan.io/tx/' + signature),
  };
}

// Only programs without a full local IDL need a fixed-account action during normalization.
// Legacy reads below recover presentation metadata without changing prior event ownership.
export function fixedPoolAction(
  signature: string,
  path: string,
  program: string,
  data: string,
  accounts: string[],
) {
  // Orca V2 already owned its settlement events before sharing the SPL cap
  // decoder. Keep that accounting action identical on new and saved maps.
  if (!isPoolProgram(program) || empirical.has(program) || (program !== orcaV2 && lateLayout(program)))
    return;
  const l = layout(program, data, accounts);
  if (!l || !l.user || !l.legs[0][0].pool) return;
  return makeAction(signature, path, program, l);
}

function matchLeg(
  leg: Leg,
  events: Event[],
  program: string,
  feeTargets: string[],
  hostFee?: Event,
): Action['poolSwap'] {
  if (!leg.pool || !leg.source || !leg.target || !leg.into || !leg.out || leg.into === leg.out)
    return;
  const inputs = events.filter((e) => e.source === leg.source && e.target === leg.into);
  const outputs = events.filter(
    // A named referral account may equal the recipient. A zero fee in
    // that account is still retained as evidence, but cannot be the payout.
    (e) =>
      e !== hostFee &&
      e.source === leg.out &&
      e.target === leg.target &&
      !(e.amount === '0' && feeTargets.includes(e.target)),
  );
  if (inputs.length !== 1 || outputs.length !== 1) return;
  const [input] = inputs,
    [output] = outputs;
  if (
    input.asset.mint === output.asset.mint ||
    BigInt(input.amount) <= 0n ||
    BigInt(output.amount) <= 0n ||
    (leg.inputMint !== undefined && leg.inputMint !== input.asset.mint) ||
    (leg.outputMint !== undefined && leg.outputMint !== output.asset.mint)
  )
    return;
  if (empirical.has(program) && (input.targetOwner !== leg.pool || output.sourceOwner !== leg.pool))
    return;
  const fees = events
    .filter(
      (e) =>
        e !== input &&
        e !== output &&
        feeTargets.includes(e.target) &&
        (((e.source === input.source || e.source === input.target) &&
          e.asset.id === input.asset.id) ||
          ((e.source === output.source || e.source === output.target) &&
            e.asset.id === output.asset.id)),
    )
    .map((e) => e.id);
  return {
    pool: leg.pool,
    input: input.id,
    output: output.id,
    ...(fees.length ? { fees } : {}),
    ...(hostFee && fees.includes(hostFee.id) ? { hostRebate: hostFee.id } : {}),
  };
}

// Pump credits cashback to the trader's volume accumulator. This is an
// executed payment to a separate account, not a second payout to the wallet.
// Legacy buy and sell append different remaining accounts. V2 names the
// accumulator directly. Never infer cashback from a router amount discrepancy.
// https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_CASHBACK_README.md
function pumpCashback(instruction: string, a: string[], reports: Action[], events: Event[]) {
  if (reports.length !== 1) return;
  const report = reports[0],
    d = report.args,
    buy = instruction.startsWith('buy'),
    v2 = instruction.endsWith('_v2');
  if (
    report.instruction !== (buy ? 'BuyEvent' : 'SellEvent') ||
    d.pool !== a[0] ||
    d.user !== a[1] ||
    d.user_base_token_account !== a[5] ||
    d.user_quote_token_account !== a[6] ||
    !/^[1-9][0-9]*$/.test(String(d.cashback))
  )
    return;
  const accumulator = v2 ? a[12] : buy ? a[20] : a[22];
  if (!accumulator) return;
  const matches = events.filter(
    (e) =>
      e.source === a[buy ? 6 : 8] &&
      e.asset.mint === a[4] &&
      e.targetOwner === accumulator &&
      e.amount === String(d.cashback) &&
      (v2 || e.target === a[buy ? 23 : 21]),
  );
  if (matches.length !== 1) return;
  return { transfer: matches[0].id, eventPath: report.path, accumulator };
}

// DLMM may pay the host into the very same account as the trader. The Swap
// event binds the fee to the pair, user and exact amount. Refuse ties.
function dlmmHostFee(data: string, accounts: string[], events: Event[]) {
  const bytes = bs58.decode(data);
  if (
    bytes.length !== 145 ||
    Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('') !==
      'e445a52e51cb9a1d516ce3becdd00ac4' ||
    bs58.encode(bytes.slice(16, 48)) !== accounts[0] ||
    bs58.encode(bytes.slice(48, 80)) !== accounts[10]
  )
    return;
  const amount = new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(137, true);
  const matches = events.filter(
    (e) =>
      e.target === accounts[9] &&
      (e.source === accounts[2] || e.source === accounts[3]) &&
      amount > 0n &&
      BigInt(e.amount) === amount,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

// Meteora DLMM Pro EvtSwap. The referral can be the trader's input
// account. Only an exact event and a unique reserve payout identify it.
// https://github.com/MeteoraAg/dlmm-pro-sdk/blob/main/commons/idls/dlmm_pro.json
function proRebate(data: string, a: string[], events: Event[]) {
  const bytes = bs58.decode(data);
  if (
    bytes.length !== 171 ||
    a[16] !== dlmmPro ||
    Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('') !==
      'e445a52e51cb9a1d1b3c15d58aaabb93' ||
    bs58.encode(bytes.slice(16, 48)) !== a[0] ||
    [88, 169, 170].some((i) => bytes[i] > 1)
  )
    return;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const fee = view.getBigUint64(153, true);
  const x = !!bytes[170];
  if (!fee || !!bytes[169] !== (x === !!bytes[88])) return;
  const matches = events.filter(
    (e) =>
      e.source === a[x ? 3 : 4] &&
      e.asset.mint === a[x ? 8 : 9] &&
      e.target === a[7] &&
      BigInt(e.amount) === fee,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function decodePoolSwaps(tx: NormalizedTransaction, raw: any) {
  if (!needsPoolSwaps(tx)) return;
  // Revalidate old fills against this decoder instead of retaining stale matches.
  tx.actions = tx.actions.filter((a) => !a.id.endsWith(':pool:1') && !a.id.endsWith(':pool:2'));
  for (const action of tx.actions) delete action.poolSwap;
  decodePoolRouters(tx, raw);
  const msg = raw.transaction.message;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  const key = (k: number | string): string => (typeof k === 'number' ? keys[k] : k);
  const program = (ix: any): string => ix.programId ?? keys[ix.programIdIndex];
  const byPath = new Map<string, Event[]>();
  let ordered: Call[] | undefined;
  for (const e of tx.events) {
    const group = byPath.get(e.path) ?? [];
    group.push(e);
    byPath.set(e.path, group);
  }
  const actions = new Map(tx.actions.map((a) => [a.id, a]));
  for (const { index, instructions } of raw.meta.innerInstructions ?? []) {
    let hyloEnd = -1;
    for (let j = -1; j < instructions.length; j++) {
      const ix = j < 0 ? msg.instructions[index] : instructions[j];
      if (!ix) continue;
      const p = program(ix),
        path = j < 0 ? String(index) : index + '.' + j;
      const id = tx.signature + ':action:' + path;
      let action = actions.get(id);
      if (!isPoolProgram(p) && !isProtocolSettlement(p) && action?.kind !== 'swap') continue;
      // Bind a routed exchange only at its router path. If its CPI boundary
      // is missing, do not promote a possible child to an independent trade.
      if (j < hyloEnd && isProtocolSettlement(p)) continue;
      if (isHyloRouter(p)) hyloEnd = instructions.length;
      const depth = j < 0 ? 1 : ix.stackHeight;
      if (depth == null) continue;
      let end = j + 1;
      while (end < instructions.length && instructions[end].stackHeight > depth) end++;
      if (end < instructions.length && instructions[end].stackHeight == null) continue;
      if (action && j >= 0) action.innerEnd = end;
      if (isProtocolSettlement(p)) {
        if (isHyloRouter(p)) hyloEnd = end;
        const call = (inst: any, n: number): SettlementCall => ({
          program: program(inst),
          accounts: (inst.accounts ?? []).map(key),
          data: inst.data ? bs58.decode(inst.data) : new Uint8Array(),
          depth: n < 0 ? 1 : inst.stackHeight,
          authority: inst.parsed?.info?.authority ?? inst.parsed?.info?.mintAuthority,
          events: byPath.get(index + '.' + n) ?? [],
        });
        const child: SettlementCall[] = [];
        for (let k = j + 1; k < end; k++) child.push(call(instructions[k], k));
        const result = protocolSettlement(call(ix, j), child);
        if (result) {
          const matched = {
            ...result,
            kind: 'swap' as const,
            ...(j >= 0 ? { innerEnd: end } : {}),
          };
          if (action) Object.assign(action, matched);
          else
            tx.actions.push({
              id,
              path,
              signature: tx.signature,
              program: p,
              eventIds: [],
              ...matched,
            });
        }
        continue;
      }
      if (!isPoolProgram(p) || !ix.data) continue;
      const accounts = (ix.accounts ?? []).map(key);
      const l = layout(p, ix.data, accounts);
      if (!l || !l.user) continue;
      const events: Event[] = [];
      let inVault = false;
      const pumpReports: Action[] = [];
      for (let k = j + 1; k < end; k++) {
        const nested = instructions[k],
          height = nested.stackHeight;
        if (
          p === pump &&
          height === depth + 1 &&
          program(nested) === pump &&
          nested.accounts?.length === 1 &&
          key(nested.accounts[0]) === accounts[15]
        ) {
          const report = actions.get(tx.signature + ':action:' + index + '.' + k);
          if (report && ['BuyEvent', 'SellEvent'].includes(report.instruction))
            pumpReports.push(report);
        }
        // DAMM v1 deposits/withdraws via its named dynamic vault program. No
        // arbitrary grandchildren (e.g. Token-2022 hooks) qualify as pool transfers.
        if (height === depth + 1)
          inVault =
            (l.settlement !== undefined && program(nested) === l.settlement) ||
            (p === damm &&
              program(nested) === dynamicVault &&
              [accounts[3], accounts[4]].includes(key(nested.accounts?.[0])));
        if (height !== depth + 1 && !(inVault && height === depth + 2)) continue;
        for (const e of byPath.get(index + '.' + k) ?? [])
          if (
            e.kind === 'transfer' &&
            [TOKEN, TOKEN22, SYSTEM, curve].includes(e.program) &&
            e.program === program(nested) &&
            (p === curve || e.program === TOKEN || e.program === TOKEN22)
          )
            events.push(e);
      }
      const buybackFee =
        !l.instruction.endsWith('_v2') && pumpReports.length === 1
          ? pumpReports[0].args.buyback_fee
          : undefined;
      if (
        buybackFee !== undefined &&
        accounts.length > 23 &&
        events.some(
          (e) =>
            e.target === accounts.at(-1) &&
            e.targetOwner === accounts.at(-2) &&
            e.asset.mint === accounts[4] &&
            e.amount === String(buybackFee),
        )
      )
        l.feeTargets!.push(accounts.at(-1)!);
      let hostFee: Event | undefined;
      if ((p === dlmm && accounts[9] !== dlmm) || (p === dlmmPro && accounts[7] !== dlmmPro)) {
        const authority = p === dlmmPro ? accounts[15] : accounts[accounts.indexOf(dlmm, 13) - 1];
        const reports = instructions
          .slice(j + 1, end)
          .filter(
            (child: any) =>
              child.stackHeight === depth + 1 &&
              program(child) === p &&
              child.accounts?.length === 1 &&
              key(child.accounts[0]) === authority &&
              child.data,
          );
        const matches = reports
          .map((r: any) => (p === dlmmPro ? proRebate : dlmmHostFee)(r.data, accounts, events))
          .filter(Boolean);
        if (matches.length === 1) hostFee = matches[0];
      }
      const fills = l.legs.map((directions) =>
        directions
          .map((leg) => matchLeg(leg, events, p, l.feeTargets ?? [], hostFee))
          .filter(Boolean),
      );
      if (fills.some((matches) => matches.length !== 1)) continue;
      if (l.validate || l.inferred) {
        const fill = fills[0][0]!;
        const input = events.find((e) => e.id === fill.input)!;
        const output = events.find((e) => e.id === fill.output)!;
        const authority = (e: Event) => {
          const parent = instructions[Number(e.path.split('.')[1])]?.parsed?.info;
          const info = e.batchIndex == null ? parent : parent?.instructions?.[e.batchIndex]?.info;
          return info?.authority ?? info?.multisigAuthority;
        };
        if (
          !l.validate?.(input, output, events, authority(output), authority(input), {
            slot: tx.slot,
            records: () =>
              invocationRecords(raw.meta.logMessages ?? [], (ordered ??= orderedCalls(raw)), {
                program: p,
                path,
              }),
            children: () =>
              instructions
                .slice(j + 1, end)
                .filter((x: any) => x.stackHeight === depth + 1 && program(x) === p && x.data)
                .map((x: any) => ({ accounts: (x.accounts ?? []).map(key), data: x.data })),
          })
        )
          continue;
        if (l.inferred) fill.inferred = true;
      }
      if (empirical.has(p)) {
        const bytes = bs58.decode(ix.data);
        const fill = fills[0][0]!;
        const offset = p === goon ? 2 : 1;
        const amount = new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(offset, true);
        if (
          events.length !== 2 ||
          events[0].id !== fill.input ||
          events[1].id !== fill.output ||
          BigInt(events[0].amount) !== amount ||
          instructions[Number(events[1].path.split('.')[1])]?.parsed?.info?.authority !== fill.pool
        )
          continue;
        fill.inferred = true;
      }
      if (!action) {
        action = makeAction(tx.signature, path, p, l);
        tx.actions.push(action);
      }
      if (action.kind !== 'swap' || action.program !== p) continue;
      if (j >= 0) action.innerEnd = end;
      if (fills.length === 1) {
        action.poolSwap = fills[0][0]!;
        if (p === pump) {
          const cashback = pumpCashback(l.instruction, accounts, pumpReports, events);
          if (cashback) {
            action.poolSwap.cashback = cashback;
            action.poolSwap.fees = [
              ...new Set([...(action.poolSwap.fees ?? []), cashback.transfer]),
            ];
          }
          // Older buys omit the trailing track_volume flag. Keep its value
          // unknown and distinguish it from a truncated monetary field.
          if (
            ['buy', 'buy_exact_quote_in'].includes(l.instruction) &&
            bs58.decode(ix.data).length === 24 &&
            pumpReports.length === 1 &&
            (action.args.min_base_amount_out !== undefined ||
              action.args.max_quote_amount_in !== undefined)
          ) {
            const prefix = 'Pump AMM ' + path + ': ';
            tx.warnings = tx.warnings.map((w) =>
              w === prefix + 'Truncated instruction'
                ? prefix + 'No trailing track_volume flag. Trade amounts are present.'
                : w,
            );
          }
        }
        if (lateLayout(p)) {
          // Refresh the old inferred label and source only after the new layout
          // passed validation. Preserve IDs, accounting links and annotations.
          const matched = makeAction(tx.signature, path, p, l);
          action.source = matched.source;
          action.instruction = matched.instruction;
          Object.assign(action.args, matched.args);
          Object.assign(action.accounts, matched.accounts);
        } else if (p === amm && !action.accounts.pool_state)
          action.accounts = makeAction(tx.signature, path, p, l).accounts;
      } else {
        // One Orca instruction can execute two pools. Preserve the original
        // accounting action; these children only describe the actual fills.
        for (let i = 0; i < fills.length; i++) {
          const childId = id + ':pool:' + (i + 1);
          if (!actions.has(childId))
            tx.actions.push({
              ...action,
              id: childId,
              swap: undefined,
              eventIds: [],
              poolSwap: fills[i][0],
            });
        }
      }
    }
  }
  decodeSanctum(tx, raw);
  decodeRfq(tx, raw);
  for (const a of tx.actions) {
    const swap = a.poolSwap;
    if (!swap) continue;
    const paths = new Set(
      tx.events
        .filter((e) => e.id === swap.input || e.id === swap.output || swap.fees?.includes(e.id))
        .map(instructionKey),
    );
    const fees = tx.events.filter(
      (e) =>
        e.kind === 'fee' &&
        ((a.program === curve && e.actionId === a.id && e.source === swap.pool) ||
          (e.program === TOKEN22 &&
            e.target.startsWith('withheld:') &&
            paths.has(instructionKey(e)))),
    );
    if (fees.length) swap.fees = [...new Set([...(swap.fees ?? []), ...fees.map((e) => e.id)])];
  }
  // A saved map may already contain later fills when an earlier venue becomes
  // decodable. Order presentation-only fills by invocation, preserving the
  // relative order of accounting actions (used to resolve ownership).
  const display = tx.actions.filter((a) => a.poolSwap && !a.swap && !a.eventIds.length);
  if (display.length > 1) {
    const entries = new Set(display);
    display.sort((a, b) => {
      const [ta, ia = -1] = a.path.split('.').map(Number),
        [tb, ib = -1] = b.path.split('.').map(Number);
      return ta - tb || ia - ib || a.id.localeCompare(b.id);
    });
    tx.actions = [...tx.actions.filter((a) => !entries.has(a)), ...display];
  }
  tx.poolDecoderVersion = poolDecoderVersion;
}

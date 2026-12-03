import { bindAccounts, type Leg, type Layout } from './pool-layout.js';
import { SYSTEM, TOKEN, TOKEN22 } from './types.js';

const scorch = 'SCoRcH8c2dpjvcJD6FiPbCSQyQgu3PcUAWj2Xxx3mqn';
const zero = 'ZERor4xhbUycZ6gb9ntrhqscUcZmAbQDjEAtCf4hbZY';
const deriverse = 'DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD';
const oneDex = 'DEXYosS6oEGvk8uCDayvwEZz4qEyDJRf9nFgYCaqPMTm';
const humid = '9H6tua7jkLhdm3w8BvgpTn5LZNU7g4ZynDmCiNN3q6Rp';
const hadron = 'HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8';

// Unpublished layouts remain inferred even when all token payments reconcile.
export const propVenues = new Map<string, [string, string]>([
  [scorch, ['Scorch', '']],
  [zero, ['ZeroFi', '']],
  [
    deriverse,
    [
      'Deriverse',
      'deriverse/jupiter-deriverse/blob/38d14f2c4844b4a1b0aaa6c09e929237da7c5736/jupiter-deriverse/src/lib.rs#L802-L973',
    ],
  ],
  [oneDex, ['1DEX', '']],
  [humid, ['HumidiFi', '']],
  [
    hadron,
    ['Hadron', 'https://idl.solana.com/?cluster=mainnet-beta&mode=history&programId=' + hadron],
  ],
]);

export function propLayout(program: string, bytes: Uint8Array, a: string[]): Layout | undefined {
  const token = (i: number) => a[i] === TOKEN || a[i] === TOKEN22;
  const u64 = (i: number) =>
    new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getBigUint64(i, true);
  const leg = bindAccounts(a);
  const settlement = (
    user: number,
    trade: Leg,
    inOwner: string,
    outOwner: string,
    amount: bigint | undefined,
    feeTargets: string[] = [],
  ): Layout => ({
    instruction: 'swap',
    inferred: true,
    user: a[user],
    legs: [[trade]],
    feeTargets,
    validate(input, output, events, authority) {
      if (
        !inOwner ||
        !outOwner ||
        authority !== outOwner ||
        input.targetOwner !== inOwner ||
        output.sourceOwner !== outOwner
      )
        return false;
      // ZeroFi's mint accounts keep market order while the vaults follow the trade.
      if (
        program === zero &&
        !(
          (input.asset.mint === a[10] && output.asset.mint === a[12]) ||
          (input.asset.mint === a[12] && output.asset.mint === a[10])
        )
      )
        return false;
      const fees = new Set<string>();
      for (const e of events) {
        if (e.id === input.id || e.id === output.id) continue;
        if (
          e.source !== input.target ||
          !feeTargets.includes(e.target) ||
          fees.has(e.target) ||
          e.asset.mint !== input.asset.mint
        )
          return false;
        fees.add(e.target);
      }
      return amount === undefined || amount === BigInt(input.amount);
    },
  });
  const n = a.length;
  // Scorch's common signing authority [0] spans many pairs. The distinct
  // market under [11] stores both mints at 16/82 and their vaults at 48/114.
  if (
    program === scorch &&
    [17, 18].includes(n) &&
    bytes.length === 34 &&
    bytes[0] === 2 &&
    token(8) &&
    token(9) &&
    a[11] === 'ojh19ojaKduoJZuaJADhcVGp4xt1TcdAvZmpVsCorch'
  )
    return settlement(1, leg(15, 2, 4, 5, 3, 6, 7), a[0], a[0], u64(18));
  // ZeroFi market state stores the self-authorized vaults at 136 and 200.
  if (
    program === zero &&
    [14, 15].includes(n) &&
    [18, 57].includes(bytes.length) &&
    bytes[0] === 16 &&
    token(9) &&
    token(11)
  )
    return settlement(8, leg(0, 6, 3, 5, 7), a[3], a[5], u64(1));
  // SwapData is repr(C), including two bytes of padding. The official Jupiter
  // adapter binds the direction, instrument and accounts (see propVenues).
  // https://github.com/deriverse/drv-smart-contract-common/blob/97982ab99f4a31c7327d1502dc4b59f2443cd404/crates/models/src/instruction_data.rs#L335-L355
  if (program === deriverse) {
    if (bytes.length !== 32 || bytes[0] !== 26 || bytes[1] > 1 || !token(13)) return;
    const createAta =
      a[n - 2] === SYSTEM && a[n - 1] === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
    const count = n - (createAta ? 2 : 0);
    if (count !== 14 && !(count === 15 && token(14))) return;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const bid = bytes[1] === 1,
      amount = data.getBigInt64(16, true),
      minimum = data.getBigInt64(24, true);
    const price = data.getBigInt64(8, true);
    if (amount <= 0n || minimum < 0n || price < 0n) return;
    const trade = bid ? leg(5, 12, 4, 3, 11, 2, 1) : leg(5, 11, 3, 4, 12, 1, 2);
    const quoteProgram = count === 15 ? a[14] : a[13];
    return {
      instruction: 'swap',
      user: a[0],
      legs: [[trade]],
      args: {
        input_crncy: bytes[1],
        instr_id: data.getUint32(4, true),
        price: String(price),
        amount: String(amount),
        min_amount_out: String(minimum),
      },
      validate(input, output, events, authority) {
        // A bid can pay out before collecting the input. Match by role, not order.
        return (
          events.length === 2 &&
          input.program === (bid ? quoteProgram : a[13]) &&
          output.program === (bid ? a[13] : quoteProgram) &&
          input.targetOwner === trade.into &&
          output.sourceOwner === trade.out &&
          authority === trade.out &&
          BigInt(input.amount) === amount &&
          BigInt(output.amount) >= minimum
        );
      },
    };
  }
  // 1DEX pool [1] contains authority [2] at 8, vaults at 121 and 201.
  // Fees paid out of the vault are already in the gross input.
  if (
    program === oneDex &&
    n === 11 &&
    bytes.length === 24 &&
    u64(0) === 0x2790cbac4cf59708n &&
    token(10)
  )
    return settlement(5, leg(1, 6, 3, 4, 7), a[2], a[2], u64(8), [a[8], a[9]]);
  // Canonical PMP E41mx3xcj8BhtAt5mK5AAxLn5uRxB1raf2JgFqSujJ2, IDL v2.0.0.
  // Decompressed SHA-256 4217380c07d9cfaac4f6d3a80582a8b77b91e56b13d1e1ee17ed9e19fed9309e.
  // https://docs.rs/crate/hadron-sdk-v2/0.4.2/source/src/instructions/swap.rs
  if (program === hadron) {
    if (
      bytes.length < 26 ||
      bytes.length > 28 ||
      bytes[0] !== 3 ||
      bytes[1] > 1 ||
      !token(0) ||
      !token(1) ||
      n < 16 ||
      a[14] !== 'SysvarC1ock11111111111111111111111111111111'
    )
      return;
    const hooks = bytes[26] ?? 0;
    const end = n - hooks;
    const spread = a[end - 1] === 'Sysvar1nstructions1111111111111111111111111';
    const mintEnd = end - (spread ? 2 : 0);
    if (mintEnd < 16 || mintEnd > 18) return;
    const x = bytes[1] === 1,
      amount = u64(2),
      minimum = u64(10);
    return {
      instruction: 'swapExactIn',
      user: a[7],
      legs: [[leg(2, 8, 9, 10, 11)]],
      feeTargets: [a[13]],
      args: {
        isX: x,
        amount: String(amount),
        minOut: String(minimum),
        expiration: String(BigInt.asIntN(64, u64(18))),
        hookAccountsLen: hooks,
        ...(bytes.length === 28 ? { flow: bytes[27] } : {}),
      },
      validate(input, output, events, authority) {
        if (
          input.program !== a[x ? 0 : 1] ||
          output.program !== a[x ? 1 : 0] ||
          input.targetOwner !== a[2] ||
          output.sourceOwner !== a[2] ||
          authority !== a[2] ||
          BigInt(output.amount) < minimum
        )
          return false;
        const mints = (x ? [input, output] : [output, input]).filter((e) => e.program === TOKEN22);
        if (mintEnd !== 16 + mints.length || !mints.every((e, i) => e.asset.mint === a[16 + i]))
          return false;
        const extras = events.filter((e) => e !== input && e !== output);
        if (extras.length > 1) return false;
        const fee = extras[0];
        if (
          fee &&
          (fee.source !== input.source ||
            fee.target !== a[13] ||
            fee.program !== input.program ||
            fee.asset.mint !== input.asset.mint)
        )
          return false;
        return BigInt(input.amount) + BigInt(fee?.amount ?? 0) === amount;
      },
    };
  }
  // HumidiFi's payload has no plain input amount. Only accept this observed
  // variant, both named mints and exactly two direct payments. The market
  // pays out first. The actual amounts come exclusively from token transfers.
  if (
    program === humid &&
    [20, 21].includes(n) &&
    bytes.length === 137 &&
    bytes[136] === 0x19 &&
    token(7) &&
    token(8)
  ) {
    if (bytes[104] === 0x36)
      return settlement(0, leg(1, 5, 3, 2, 4, 11, 10), a[1], a[1], undefined);
    if (bytes[104] === 0x37)
      return settlement(0, leg(1, 4, 2, 3, 5, 10, 11), a[1], a[1], undefined);
  }
  return;
}

import { bindAccounts, type Leg, type Layout } from './pool-layout.js';
import { SYSTEM, TOKEN, TOKEN22 } from './types.js';

export const manifest = 'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms';
const phoenix = 'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY';
const mercurial = 'MERLuDFBMmsHnsBPZw2sDQZHvXFMwp8EdjudcU2HKky';
const meta = 'FUTARELBfJfQ8RDGhg1wdhddq1odMAJUePHFuBYfUxKq';
const lend = 'jupZ4m2GqUCJ5iueMfzQf8khFfH31d4XAQt3RzCT9Vd';
const liquidity = 'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC';
const archer = 'Archer8kgiavM61GyusMzaaS2ft5sALtNsD1HxkUPMhy';
const riptide = 'riptK81hDxhe5pW5jSzSM9iRA8azgEgLJ4dXkPtBS7j';
const kipseli = '3TK9D8aoBFYjYZtKCjciPrVrRStsnvo7KmpcJqDavpaU';

export const otherVenues = new Map<string, [string, string]>([
  [
    manifest,
    ['Manifest', 'CKS-Systems/manifest/blob/main/programs/manifest/src/program/instruction.rs'],
  ],
  [phoenix, ['Phoenix', 'Ellipsis-Labs/phoenix-v1/blob/master/src/program/instruction.rs']],
  [
    mercurial,
    ['Mercurial', 'mercurial-finance/stable-swap-n-pool-instructions/blob/main/src/instruction.rs'],
  ],
  [
    meta,
    [
      'MetaDAO',
      'metaDAOproject/programs/blob/develop/programs/futarchy/src/instructions/spot_swap.rs',
    ],
  ],
  [lend, ['JupLend AMM', 'jup-ag/jupiter-lend/blob/main/target/idl/dex.json']],
  [archer, ['Archer', '']],
  [
    riptide,
    ['Riptide', 'https://idl.solana.com/?cluster=mainnet-beta&mode=history&programId=' + riptide],
  ],
  [kipseli, ['Kipseli', '']],
]);

export const isOrderBook = (program: string) => program === manifest || program === phoenix;
const token = (program: string) => program === TOKEN || program === TOKEN22;

export function otherLayout(program: string, b: Uint8Array, a: string[]): Layout | undefined {
  const leg = bindAccounts(a);
  const u64 = (offset: number) =>
    new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(offset, true);
  const tag = (hex: string) =>
    Array.from(b.slice(0, 8), (v) => v.toString(16).padStart(2, '0')).join('') === hex;

  if (
    program === manifest &&
    b.length === 19 &&
    (b[0] === 4 || b[0] === 13) &&
    b[17] <= 1 &&
    b[18] <= 1
  ) {
    // V2 inserts a separate token owner after the payer. Remaining mint and
    // global accounts vary by token program and are not trader settlements.
    const m = b[0] === 13 ? 2 : 1;
    if (a[m + 1] !== SYSTEM || !token(a[m + 6])) return;
    return {
      instruction: m === 2 ? 'swap_v2' : 'swap',
      user: a[m - 1],
      legs: [[b[17] ? leg(m, m + 2, m + 4, m + 5, m + 3) : leg(m, m + 3, m + 5, m + 4, m + 2)]],
    };
  }
  // Phoenix can send the proceeds before collecting payment. Its immediate
  // or cancel packet encodes Bid = 0, Ask = 1 after the packet variant (2).
  if (
    program === phoenix &&
    b[0] === 0 &&
    b[1] === 2 &&
    b[2] <= 1 &&
    a[0] === phoenix &&
    a[8] === TOKEN
  )
    return {
      instruction: 'swap',
      user: a[3],
      legs: [[b[2] ? leg(2, 4, 6, 7, 5) : leg(2, 5, 7, 6, 4)]],
    };

  if (
    program === mercurial &&
    b.length === 17 &&
    b[0] === 4 &&
    a[1] === TOKEN &&
    a.length >= 8 &&
    a.length <= 14
  ) {
    const end = a.length - 2;
    const directions: Leg[] = [];
    for (let i = 4; i < end; i++)
      for (let j = 4; j < end; j++) if (i !== j) directions.push(leg(0, end, i, j, end + 1));
    return {
      instruction: 'exchange',
      user: a[3],
      legs: [directions],
      validate: (input, output) =>
        BigInt(input.amount) === u64(1) &&
        input.targetOwner === a[2] &&
        output.sourceOwner === a[2],
    };
  }
  if (
    program === meta &&
    b.length === 25 &&
    tag('a7610ce7ed4ea6fb') &&
    b[16] <= 1 &&
    a[6] === TOKEN
  )
    return {
      instruction: 'spot_swap',
      user: a[5],
      legs: [[b[16] ? leg(0, 1, 3, 4, 2) : leg(0, 2, 4, 3, 1)]],
    };

  if (
    program === lend &&
    b.length === 25 &&
    b[8] <= 1 &&
    a[20] === liquidity &&
    token(a[21]) &&
    token(a[22])
  ) {
    const exactIn = tag('8dac0ad04509389a');
    if (!exactIn && !tag('ce24950ea3849401')) return;
    return {
      instruction: exactIn ? 'swap_in' : 'swap_out',
      user: a[0],
      settlement: liquidity,
      legs: [[b[8] ? leg(1, 2, 13, 14, 6, 7, 8) : leg(1, 3, 14, 13, 5, 8, 7)]],
      validate: (input, output) =>
        input.targetOwner === a[19] &&
        output.sourceOwner === a[19] &&
        BigInt(exactIn ? input.amount : output.amount) === u64(9),
    };
  }

  const settlement = (directions: Leg[], amount?: bigint) =>
    ({
      instruction: 'swap',
      user: a[0],
      legs: [directions],
      validate: (input, output, events, authority) =>
        events.length === 2 &&
        events[0] === input &&
        input.targetOwner === a[1] &&
        output.sourceOwner === a[1] &&
        authority === a[1] &&
        (amount === undefined || BigInt(input.amount) === amount),
    }) satisfies Layout;
  if (
    program === archer &&
    b[0] === 15 &&
    (b.length === 19 || b.length === 23) &&
    b[17] <= 1 &&
    b[18] <= 1 &&
    token(a[9]) &&
    token(a[10])
  ) {
    const ask = b[17] === 1;
    const trade = settlement([ask ? leg(1, 7, 5, 6, 8, 3, 4) : leg(1, 8, 6, 5, 7, 4, 3)]);
    // Legacy callers can encode lots in 19 bytes. The SDK's 23-byte atom
    // limits and builder fee cannot be applied to that different wire format.
    if (b.length === 19) return { ...trade, inferred: true };
    const books = a.slice(a[11] === 'Sysvar1nstructions1111111111111111111111111' ? 12 : 11);
    const amount = u64(1),
      threshold = u64(9),
      exactOut = b[18] === 1;
    const ppm = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(19, true);
    if (
      !books.length ||
      books.length > 48 ||
      new Set(books).size !== books.length ||
      !amount ||
      (exactOut && !threshold) ||
      ppm > 10000
    )
      return;
    return {
      ...trade,
      source:
        'https://github.com/ballista-tech/archer-sdk/blob/3422d8b4272462d3a02c8560a7c19430729977e9/src/onchain/builders/swap.rs',
      args: {
        amount: String(amount),
        threshold: String(threshold),
        side: b[17],
        mode: b[18],
        builder_fee_ppm: ppm,
      },
      validate: (input, output, events, authority) =>
        trade.validate(input, output, events, authority) &&
        input.program === a[ask ? 9 : 10] &&
        output.program === a[ask ? 10 : 9] &&
        BigInt(input.amount) <= (exactOut ? threshold : amount) &&
        BigInt(output.amount) >= (exactOut ? amount : threshold),
    };
  }
  // Riptide v2.1.0 canonical PMP 3r2wJ9gWVibHU3BnnozhcsWWbmTNCKDcGxYMQzyA17L9.
  // Decompressed SHA-256 dc84c88e467915010cbcd61efe1347fb898b95ae848645c57acc18cefefce045.
  if (
    program === riptide &&
    b[0] === 2 &&
    b[9] <= 1 &&
    token(a[8]) &&
    token(a[9]) &&
    a[10] === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' &&
    a[11] === 'Sysvar1nstructions1111111111111111111111111'
  ) {
    // Only None and OtherAmountThreshold have a directly checkable bound.
    if (
      !((b[10] === 0 && b.length === 12) || (b[10] === 2 && b.length === 20)) ||
      b[b.length - 1] > 1
    )
      return;
    const inputA = b[9] === 1,
      amount = u64(1),
      minimum = b[10] === 2 ? u64(11) : 0n,
      partial = b[b.length - 1] === 1;
    const trade = settlement([inputA ? leg(1, 4, 6, 7, 5, 2, 3) : leg(1, 5, 7, 6, 4, 3, 2)]);
    return {
      ...trade,
      instruction: 'SwapExactIn',
      args: {
        amountIn: String(amount),
        amountIsTokenA: inputA,
        slippageTolerance: b[10] === 2 ? { OtherAmountThreshold: String(minimum) } : 'None',
        allowPartialFill: partial,
      },
      validate: (input, output, events, authority) =>
        trade.validate(input, output, events, authority) &&
        input.program === a[inputA ? 8 : 9] &&
        output.program === a[inputA ? 9 : 8] &&
        (partial ? BigInt(input.amount) <= amount : BigInt(input.amount) === amount) &&
        BigInt(output.amount) >= minimum,
    };
  }
  if (
    program === kipseli &&
    (b.length === 25 || b.length === 26) &&
    tag('f0e02621b01ff1af') &&
    token(a[8])
  )
    return {
      ...settlement([leg(1, 6, 2, 3, 7, 4, 5), leg(1, 7, 3, 2, 6, 5, 4)], u64(8)),
      inferred: true,
    };
}

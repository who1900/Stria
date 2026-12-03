import { bindAccounts, type Leg, type Layout } from './pool-layout.js';
import { SYSTEM, TOKEN, TOKEN22 } from './types.js';

const manifest = 'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms';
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
  [riptide, ['Riptide', '']],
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

  // These three layouts have no pinned IDL here. In the sampled program-owned
  // accounts the two mints occur at offsets 40/72 (Archer) or 72/104.
  // Require both vault authorities, the actual payout signer, both mints
  // and unambiguous settlement. Never label these matches as documented.
  const inferred = (directions: Leg[], amount?: bigint): Layout => ({
    instruction: 'swap',
    user: a[0],
    legs: [directions],
    inferred: true,
    validate: (input, output, events, authority) =>
      events.length === 2 &&
      events[0] === input &&
      input.targetOwner === a[1] &&
      output.sourceOwner === a[1] &&
      authority === a[1] &&
      (amount === undefined || BigInt(input.amount) === amount),
  });
  if (
    program === archer &&
    b[0] === 15 &&
    (b.length === 19 || b.length === 23) &&
    b[17] <= 1 &&
    token(a[9]) &&
    token(a[10])
  )
    // The instruction quantity can be in lots. Only use actual SPL transfers.
    return inferred([b[17] ? leg(1, 7, 5, 6, 8, 3, 4) : leg(1, 8, 6, 5, 7, 4, 3)]);
  if (
    program === riptide &&
    b.length === 12 &&
    b[0] === 2 &&
    b[9] === 1 &&
    token(a[8]) &&
    token(a[9])
  )
    return inferred([leg(1, 4, 6, 7, 5, 2, 3)], u64(1));
  if (
    program === kipseli &&
    (b.length === 25 || b.length === 26) &&
    tag('f0e02621b01ff1af') &&
    token(a[8])
  )
    return inferred([leg(1, 6, 2, 3, 7, 4, 5), leg(1, 7, 3, 2, 6, 5, 4)], u64(8));
}

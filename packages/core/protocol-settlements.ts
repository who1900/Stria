import bs58 from 'bs58';
import { SYSTEM, TOKEN, TOKEN22, type Action, type Event } from './types.js';

export const lending = 'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9';
const liquidity = 'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC';
const router = 'hyRouTRDAgn65xyyJ3L5c4k5SFmSdr3NxDV8Euzjy3f';
const exchange = 'HYEXCHtHkBagdStcJCp3xbbb9B7sdMdWXFNj6mdsG4hn';
const hyloSource =
  'https://github.com/hylo-so/sdk/blob/c4a75b1af11a6a35aa1ae2402fc076af6ccd8263/hylo-idl/idls/';
const lendSource =
  'https://github.com/jup-ag/jupiter-lend/blob/7960a14a5a760abc41db3ed1395dc5cb56a1f8db/target/idl/';
export const isProtocolSettlement = (p: string) => p === lending || p === router || p === exchange;
export type SettlementCall = {
  program: string;
  data: Uint8Array;
  accounts: string[];
  depth: number;
  authority?: string;
  events: Event[];
};
type Result = Pick<
  Action,
  'protocol' | 'instruction' | 'source' | 'accounts' | 'args' | 'poolSwap'
>;
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const tag = (b: Uint8Array) => (b.length >= 8 ? view(b).getBigUint64(0) : undefined);
const address = (b: Uint8Array, i: number) => bs58.encode(b.subarray(i, i + 32));
const token = (p: string) => p === TOKEN || p === TOKEN22;
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const moves = (calls: SettlementCall[]) =>
  calls.flatMap((c) =>
    c.events.filter((e) => ['transfer', 'burn', 'mint'].includes(e.kind)).map((e) => ({ e, c })),
  );

// A redemption destroys shares. The lending program requests a signed i128
// withdrawal from liquidity, which pays the underlying token to the recipient.
function redeem(ix: SettlementCall, children: SettlementCall[]): Result | undefined {
  const { accounts: a, data: b } = ix;
  if (
    b.length !== 16 ||
    tag(b) !== 0xb80c569546c461e1n ||
    a.length !== 18 ||
    a[5] === a[6] ||
    a[13] !== liquidity ||
    !token(a[15]) ||
    a[16] !== 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' ||
    a[17] !== SYSTEM
  )
    return;
  const shares = view(b).getBigUint64(8, true);
  const calls = children.filter((c) => c.depth === ix.depth + 1);
  const [burn, operate] = calls;
  const events = moves(children);
  if (calls.length !== 2 || operate.program !== liquidity || events.length !== 2) return;
  const [{ e: input, c: first }, { e: output, c: payout }] = events;
  const d = operate.data;
  if (
    first !== burn ||
    children.indexOf(payout) <= children.indexOf(operate) ||
    payout.depth !== operate.depth + 1 ||
    d.length !== 105 ||
    tag(d) !== 0xd96ad06374972a87n ||
    d[104] !== 1 ||
    !same(operate.accounts, [
      a[4],
      a[12],
      a[7],
      a[5],
      a[10],
      a[8],
      liquidity,
      a[9],
      a[2],
      liquidity,
      liquidity,
      a[11],
      a[15],
    ]) ||
    burn.program !== a[15] ||
    payout.program !== a[15] ||
    input.program !== a[15] ||
    output.program !== a[15] ||
    !shares ||
    input.kind !== 'burn' ||
    input.asset.mint !== a[6] ||
    input.amount !== String(shares) ||
    input.source !== a[1] ||
    burn.authority !== a[0] ||
    output.kind !== 'transfer' ||
    output.asset.mint !== a[5] ||
    output.source !== a[10] ||
    output.sourceOwner !== a[12] ||
    payout.authority !== a[12] ||
    output.target !== a[2] ||
    output.targetOwner !== address(d, 40) ||
    BigInt(output.amount) <= 0n
  )
    return;
  const supply = (view(d).getBigInt64(16, true) << 64n) + view(d).getBigUint64(8, true);
  if (supply !== -BigInt(output.amount) || d.subarray(24, 40).some(Boolean)) return;
  return {
    protocol: 'Jupiter Lend',
    instruction: 'redeem',
    source: lendSource + 'lending.json',
    accounts: {
      user: a[0],
      user_source: a[1],
      user_destination: a[2],
      lending: a[4],
      vault: a[10],
      liquidity: a[12],
    },
    args: { shares: String(shares), operate_source: lendSource + 'liquidity.json' },
    poolSwap: {
      pool: null,
      input: input.id,
      output: output.id,
      settlement: { kind: 'lend-redeem', address: a[4] },
    },
  };
}

// Borsh Option<SlippageConfig> holds two (u64, i8) fixed-point values.
const slippage = (b: Uint8Array, i: number) =>
  (b[i] === 0 && b.length === i + 1) || (b[i] === 1 && b.length === i + 19);

// A stable-to-lever EXO conversion burns the net input and mints the
// output. The reverse operation has a different fee and event layout.
function convertExo(
  ix: SettlementCall,
  swap: SettlementCall,
  children: SettlementCall[],
): Result | undefined {
  const a = swap.accounts,
    b = swap.data;
  if (
    tag(b) !== 0xdf26fce20cfbc2d7n ||
    !slippage(b, 16) ||
    a.length !== 18 ||
    a[15] !== TOKEN ||
    a[17] !== exchange ||
    a[11] === a[12]
  )
    return;
  const [src, dst, mIn, mOut, issuer] = [10, 9, 11, 12, 3];
  const amount = view(b).getBigUint64(8, true);
  const routed = ix !== swap,
    v2 = tag(ix.data) === 0xbb64facc31c4af14n;
  if (
    routed &&
    ((!v2 && tag(ix.data) !== 0xe517cb977ae3ad2an) ||
      !slippage(ix.data, 80) ||
      swap.depth !== ix.depth + 1 ||
      !same(ix.accounts.slice(v2 ? 1 : 0), a) ||
      address(ix.data, 8) !== a[mIn] ||
      address(ix.data, 40) !== a[mOut] ||
      view(ix.data).getBigUint64(72, true) !== amount)
  )
    return;
  const calls = routed ? children.slice(1) : children;
  const report = calls.at(-1);
  if (
    !report ||
    report.program !== exchange ||
    !same(report.accounts, [a[16]]) ||
    tag(report.data) !== 0xe445a52e51cb9a1dn ||
    tag(report.data.subarray(8)) !== 0xfeee3e0d26df5d3en ||
    calls.some((c) => c.depth !== swap.depth + 1)
  )
    return;
  const events = moves(calls);
  if (
    events.length < 2 ||
    events.length > 3 ||
    events.some(({ e, c }) => e.program !== TOKEN || c.program !== TOKEN || BigInt(e.amount) <= 0n)
  )
    return;
  const burn = events.find(({ e }) => e.kind === 'burn'),
    mint = events.find(({ e }) => e.kind === 'mint'),
    fee = events.find(({ e }) => e.kind === 'transfer');
  if (
    !burn ||
    !mint ||
    events.length !== 2 + Number(!!fee) ||
    events.indexOf(burn) > events.indexOf(mint) ||
    burn.c.authority !== a[0] ||
    burn.e.source !== a[src] ||
    burn.e.asset.mint !== a[mIn] ||
    mint.c.authority !== a[issuer] ||
    mint.e.target !== a[dst] ||
    mint.e.asset.mint !== a[mOut]
  )
    return;
  if (
    fee &&
    (fee.c.authority !== a[0] ||
      fee.e.source !== a[src] ||
      fee.e.asset.mint !== a[mIn] ||
      fee.e.target !== a[8] ||
      fee.e.targetOwner !== a[6])
  )
    return;
  if (BigInt(burn.e.amount) + BigInt(fee?.e.amount ?? 0) !== amount) return;
  // The event stores unsigned fixed-point values with a signed exponent.
  const matches = (offset: number, n: string, decimals: number) =>
    view(report.data).getBigUint64(offset, true) === BigInt(n) &&
    view(report.data).getInt8(offset + 8) === -decimals;
  if (
    report.data.length < 84 ||
    address(report.data, 16) !== a[13] ||
    !matches(48, burn.e.amount, burn.e.asset.decimals) ||
    !matches(57, fee?.e.amount ?? '0', burn.e.asset.decimals) ||
    !matches(75, mint.e.amount, mint.e.asset.decimals)
  )
    return;
  return {
    protocol: 'Hylo Exchange',
    instruction: 'convert_stable_to_lever_exo',
    source: hyloSource + 'hylo_exchange.json',
    accounts: {
      user: a[0],
      user_source: a[src],
      user_destination: a[dst],
      exo_pair: a[2],
      exchange,
    },
    args: {
      amount: String(amount),
      ...(routed
        ? {
            router_instruction: v2 ? 'route_v2' : 'route',
            router_source: hyloSource + 'hylo_router.json',
          }
        : {}),
    },
    poolSwap: {
      pool: null,
      input: burn.e.id,
      output: mint.e.id,
      fees: fee ? [fee.e.id] : [],
      settlement: { kind: 'hylo-exchange', address: a[2] },
    },
  };
}

function hylo(ix: SettlementCall, children: SettlementCall[]): Result | undefined {
  const routed = ix.program === router;
  const swap = routed ? children[0] : ix;
  if (!swap || swap.program !== exchange) return;
  if (swap.accounts.length === 18) return convertExo(ix, swap, children);
  const { accounts: a, data: b } = swap;
  const reverse = tag(b) === 0x0edf46c0e5c471a6n;
  if (
    (!reverse && tag(b) !== 0xea4ff7f43d7d1233n) ||
    !slippage(b, 16) ||
    a.length !== 25 ||
    a[21] !== TOKEN ||
    a[24] !== exchange ||
    a[15] === a[16]
  )
    return;
  const amount = view(b).getBigUint64(8, true);
  const [src, dst, vIn, vOut, mIn, mOut, ownerIn, ownerOut] = reverse
    ? [14, 13, 11, 10, 16, 15, 7, 6]
    : [13, 14, 10, 11, 15, 16, 6, 7];
  const version2 = tag(ix.data) === 0xbb64facc31c4af14n;
  if (
    routed &&
    ((!version2 && tag(ix.data) !== 0xe517cb977ae3ad2an) ||
      !slippage(ix.data, 80) ||
      swap.depth !== ix.depth + 1 ||
      children.slice(1).some((c) => c.depth <= swap.depth) ||
      !same(ix.accounts.slice(version2 ? 1 : 0), a) ||
      address(ix.data, 8) !== a[mIn] ||
      address(ix.data, 40) !== a[mOut] ||
      view(ix.data).getBigUint64(72, true) !== amount)
  )
    return;
  const events = moves(children);
  if (
    events.length < 2 ||
    events.length > 3 ||
    events.some(
      ({ e, c }) => e.program !== TOKEN || c.program !== TOKEN || c.depth !== swap.depth + 1,
    )
  )
    return;
  const transfers = events.filter(({ e }) => e.kind === 'transfer');
  if (transfers.length !== 2) return;
  const [{ e: input, c: debit }, { e: output, c: credit }] = transfers;
  if (
    !amount ||
    input.amount !== String(amount) ||
    input.source !== a[src] ||
    input.target !== a[vIn] ||
    input.asset.mint !== a[mIn] ||
    debit.authority !== a[0] ||
    input.targetOwner !== a[ownerIn] ||
    output.source !== a[vOut] ||
    output.target !== a[dst] ||
    output.asset.mint !== a[mOut] ||
    output.sourceOwner !== a[ownerOut] ||
    credit.authority !== a[ownerOut] ||
    BigInt(output.amount) <= 0n
  )
    return;
  // Internal stablecoin issuance/burn belongs to the protocol's pool. Never
  // count it as proceeds or create an additional execution from it.
  const internal = events.find(({ e }) => e.kind !== 'transfer');
  if (internal) {
    const { e, c } = internal;
    if (
      e.asset.mint !== a[17] ||
      !(
        (e.kind === 'mint' &&
          e.target === a[12] &&
          e.targetOwner === a[8] &&
          c.authority === a[5]) ||
        (e.kind === 'burn' && e.source === a[12] && e.sourceOwner === a[8] && c.authority === a[8])
      )
    )
      return;
  }
  return {
    protocol: 'Hylo Exchange',
    instruction: reverse ? 'swap_usdc_to_exo' : 'swap_exo_to_usdc',
    source: hyloSource + 'hylo_exchange.json',
    accounts: {
      user: a[0],
      user_source: a[src],
      user_destination: a[dst],
      exo_pair: a[3],
      usdc_pair: a[4],
      exchange,
    },
    args: {
      amount: String(amount),
      ...(routed
        ? {
            router_instruction: version2 ? 'route_v2' : 'route',
            router_source: hyloSource + 'hylo_router.json',
          }
        : {}),
      ...(internal ? { internal_event: internal.e.id } : {}),
    },
    poolSwap: {
      pool: null,
      input: input.id,
      output: output.id,
      settlement: { kind: 'hylo-exchange', address: a[3] },
    },
  };
}

export function protocolSettlement(ix: SettlementCall, children: SettlementCall[]) {
  if (ix.program === lending) return redeem(ix, children);
  if (ix.program === router || ix.program === exchange) return hylo(ix, children);
}
export const isHyloRouter = (p: string) => p === router;

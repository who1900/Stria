import bs58 from 'bs58';
import { SYSTEM, TOKEN, TOKEN22, type Event } from './types.js';

export type Row = { ix: any; path: string; depth: number };
export const perps = 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu';
const orders = 'j1o2qRpjcyUwEvwtcfhEQefh773ZgjxcVRry7LDqg5X';
const dlmm = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const hawk = 'FqGg2Y1FNxMiGd51Q6UETixQWkF5fB92MysbYogRJb3P';
const pump = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const ata = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const authority = 'ArsDfE54RTkC3zhtzPdtvTtKw9XSV5w1PCTBFVGiLd52';
const schemas = new Map([
  [perps, 'https://idl.solana.com/api/idl?programId=' + perps],
  [orders, 'https://idl.solana.com/api/idl?programId=' + orders],
  [
    dlmm,
    'https://github.com/MeteoraAg/dlmm-sdk/blob/1532e540db41ac405dbf4c5bb2ddfceaa1f98ff1/idls/dlmm.json',
  ],
  [hawk, 'https://unpkg.com/@hawksightco/hawk-sdk@1.3.289/dist/idl/iyf-main-idl.js'],
]);
export const refundSchema = (program: string) => schemas.get(program);
// The same address can be recreated and still be funded at transaction end.
// Only a later System creation proves the previous lifetime had ended.
export function lifetimeEnded(
  rows: Row[],
  after: number,
  program: string,
  account: string,
  post?: string,
) {
  return (
    post === '0' ||
    (post !== undefined &&
      rows
        .slice(after)
        .some(
          ({ ix }) =>
            ix.programId === SYSTEM &&
            ['createAccount', 'createAccountWithSeed'].includes(ix.parsed?.type) &&
            ix.parsed.info?.newAccount === account &&
            ix.parsed.info.owner === program,
        ))
  );
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const key = (b: Uint8Array, i: number) => bs58.encode(b.slice(i, i + 32));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// Match a single Anchor self-CPI in the caller's direct children. The event
// establishes identity only. Amounts released by closure come from the journal.
function event(children: Row[], program: string, signer: string, tag: string, size: number) {
  const candidates = children.filter(
    ({ ix }) =>
      ix.programId === program &&
      ix.accounts?.length === 1 &&
      ix.accounts[0] === signer &&
      typeof ix.data === 'string',
  );
  if (candidates.length !== 1) return;
  const bytes = bs58.decode(candidates[0].ix.data);
  if (bytes.length !== size || hex(bytes.slice(0, 16)) !== 'e445a52e51cb9a1d' + tag) return;
  return { bytes, path: candidates[0].path };
}

function position(data: Uint8Array, a: string[], children: Row[]) {
  const tag = hex(data);
  const sender =
    tag === '7b86510031446262' ? 4 : ['ae5a2373ba2893e2', '3b7cd4765b986e9d'].includes(tag) ? 1 : 0;
  const signer = 'D1ZN9Wj1fRSUQfCjhvnu1hqDMT7hzjzBBpi12nVniYD6';
  if (!sender || a[sender + 2] !== signer || a[sender + 3] !== dlmm) return;
  const e = event(children, dlmm, signer, 'ffc4106b1cca3580', 80);
  // close_position_if_empty can succeed without closing. Require PositionClose.
  if (!e || key(e.bytes, 16) !== a[0] || key(e.bytes, 48) !== a[sender]) return;
  return {
    source: a[0],
    target: a[sender + 1],
    path: e.path,
    reason:
      'Meteora DLMM emitted PositionClose at ' +
      e.path +
      '. The instruction names this rent receiver. The amount is the position balance at closure.',
  };
}

function order(data: Uint8Array, a: string[], children: Row[]) {
  const tag = hex(data.slice(0, 8));
  const fill = tag === 'e87a7319c78f88a2',
    flash = tag === 'fc681286a44e128c',
    cancel = tag === '5f81edf00831df84',
    dust = tag === 'c570bda44f3017f6';
  if (!fill && !flash && !cancel && !dust) return;
  const index = fill ? 14 : flash ? 11 : dust ? 9 : 7;
  if (a[index] !== authority || a[index + 1] !== orders) return;
  const [, target, source] = a,
    escrow = a[fill ? 7 : 3],
    token = a[fill ? 9 : flash ? 7 : 6];
  if (![TOKEN, TOKEN22].includes(token)) return;
  if (fill) {
    if (data.length < 20 || view(data).getUint32(16, true) !== data.length - 20 || a[13] !== SYSTEM)
      return;
  } else if (
    data.length !== (cancel ? 8 : 16) ||
    (dust && (a[7] !== SYSTEM || a[8] !== ata)) ||
    (flash && a[10] !== SYSTEM)
  )
    return;
  const e = cancel
    ? event(children, orders, authority, 'ae428d1104e0a24d', 48)
    : dust
      ? event(children, orders, authority, '7cbe4a1cb128c8dc', 56)
      : event(children, orders, authority, 'bddb7fd34ee661ee', 112);
  if (!e || key(e.bytes, 16) !== source) return;
  if (fill || flash) {
    // A partial TradeEvent cannot establish that the order closed. Do not
    // confuse the maker's input or the escrow reserve with the order balance.
    if (
      key(e.bytes, 48) !== a[0] ||
      view(e.bytes).getBigUint64(80, true) !== 0n ||
      view(e.bytes).getBigUint64(96, true) === 0n ||
      (fill && view(e.bytes).getBigUint64(96, true) !== view(data).getBigUint64(8, true))
    )
      return;
  } else if (dust && view(e.bytes).getBigUint64(48, true) !== view(data).getBigUint64(8, true))
    return;
  const closes = children.filter(
    ({ ix }) =>
      ix.programId === token &&
      ix.parsed?.type === 'closeAccount' &&
      ix.parsed.info?.account === escrow &&
      ix.parsed.info.owner === source &&
      ix.parsed.info.destination === target,
  );
  if (closes.length !== 1) return;
  return {
    source,
    target,
    path: closes[0].path,
    reason:
      'Jupiter Limit Order v2 recorded ' +
      (cancel || dust ? 'cancellation' : 'the final fill') +
      ' at ' +
      e.path +
      '. The escrow closed to the maker. The separate order balance reconciles to the same recipient.',
  };
}

export function stateClosure(program: string, data: Uint8Array, a: string[], children: Row[]) {
  if (program === dlmm) return position(data, a, children);
  if (program === orders) return order(data, a, children);
}

// The Pump close already credits the user PDA. The enclosing Hawksight call
// can forward that same amount to its signing authority. Keep the two steps
// distinct and mark the second as inferred, never as a second Pump payment.
export function forwardedRefund(
  row: Row,
  children: Row[],
  descendants: Row[],
  events: Event[],
  signers: Set<string>,
) {
  const { ix } = row;
  if (
    ix.programId !== hawk ||
    hex(bs58.decode(ix.data)) !== 'ca38b73c6dda930a' ||
    ix.accounts.length !== 5 ||
    children.length !== 1 ||
    descendants.length !== 2
  )
    return;
  const [source, target, accumulator, signer, program] = ix.accounts;
  if (
    !signers.has(target) ||
    new Set(ix.accounts).size !== 5 ||
    program !== pump ||
    signer !== 'GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR'
  )
    return;
  const child = children[0],
    call = child.ix;
  if (
    call.programId !== pump ||
    !call.data ||
    hex(bs58.decode(call.data)) !== 'f945a4da9667548a' ||
    call.accounts?.length !== 4 ||
    [source, accumulator, signer, pump].some((k, i) => call.accounts[i] !== k)
  )
    return;
  const e = event(
    descendants.filter((r) => r.depth === child.depth + 1),
    pump,
    signer,
    '929fbdac925838f4',
    88,
  );
  if (!e || key(e.bytes, 16) !== source) return;
  const closed = events.filter(
    (x) =>
      x.path === child.path &&
      x.program === pump &&
      x.kind === 'close' &&
      x.source === accumulator &&
      x.target === source &&
      BigInt(x.amount) > 0n,
  );
  if (closed.length !== 1) return;
  return {
    source,
    target,
    path: e.path,
    amount: BigInt(closed[0].amount),
    reason:
      'Pump credited the user PDA at ' +
      child.path +
      '. The PDA debit and the signing Hawksight authority credit are consistent with forwarding the same amount inside instruction ' +
      row.path +
      '.',
  };
}

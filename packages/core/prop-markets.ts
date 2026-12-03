import { bindAccounts, type Leg, type Layout } from './pool-layout.js';
import { TOKEN, TOKEN22 } from './types.js';

const scorch = 'SCoRcH8c2dpjvcJD6FiPbCSQyQgu3PcUAWj2Xxx3mqn';
const zero = 'ZERor4xhbUycZ6gb9ntrhqscUcZmAbQDjEAtCf4hbZY';
const deriverse = 'DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD';
const oneDex = 'DEXYosS6oEGvk8uCDayvwEZz4qEyDJRf9nFgYCaqPMTm';
const humid = '9H6tua7jkLhdm3w8BvgpTn5LZNU7g4ZynDmCiNN3q6Rp';
const hadron = 'HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8';

// Observed layouts. Requiring actual SPL payments and their authorities guards
// the direction and execution amount. These remain labelled inferred because
// present-day account snapshots cannot establish historical market state.
export const propVenues = new Map<string, [string, string]>([
  [scorch, ['Scorch', '']],
  [zero, ['ZeroFi', '']],
  [deriverse, ['Deriverse', 'deriverse/dflow-deriverse']],
  [oneDex, ['1DEX', '']],
  [humid, ['HumidiFi', '']],
  [hadron, ['Hadron', '']],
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
    separateFee = false,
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
      let paid = BigInt(input.amount);
      const fees = new Set<string>();
      for (const e of events) {
        if (e.id === input.id || e.id === output.id) continue;
        if (
          e.source !== (separateFee ? input.source : input.target) ||
          !feeTargets.includes(e.target) ||
          fees.has(e.target) ||
          e.asset.mint !== input.asset.mint
        )
          return false;
        fees.add(e.target);
        if (separateFee) paid += BigInt(e.amount);
      }
      return amount === undefined || amount === paid;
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
  // Deriverse instrument [5] stores the two mints at 416/448. On the buy
  // side settlement pays out before debiting the trader.
  if (
    program === deriverse &&
    [14, 15].includes(n) &&
    bytes.length === 32 &&
    bytes[0] === 26 &&
    bytes[1] <= 1 &&
    token(13)
  )
    return bytes[1]
      ? settlement(0, leg(5, 12, 4, 3, 11, 2, 1), a[4], a[3], u64(16))
      : settlement(0, leg(5, 11, 3, 4, 12, 1, 2), a[3], a[4], u64(16));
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
  if (
    program === hadron &&
    [18, 19].includes(n) &&
    [26, 28].includes(bytes.length) &&
    bytes[0] === 3 &&
    bytes[1] <= 1 &&
    token(0) &&
    token(1)
  )
    return settlement(7, leg(2, 8, 9, 10, 11), a[2], a[2], u64(2), [a[13]], true);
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

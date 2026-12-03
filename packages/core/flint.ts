import { bindAccounts, type Layout } from './pool-layout.js';
import { TOKEN } from './types.js';

export const flintProgram = 'FLiNTXPwppyoJabCoxc2uiiRygAHpmMXajiDXo2Ub1z';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

// https://docs.flintlabs.dev/overview/exchange#markets
// Each SpotMarket has a base vault. A single GlobalMarket holds USDC for
// multiple markets. Observed state stores mint/vault at 312/344 and 80/112
// respectively. The docs describe these roles but do not publish the wire ABI.
// Keep the layout inferred and restrict it to the observed global swap form.
export function flintLayout(bytes: Uint8Array, a: string[]): Layout | undefined {
  if (
    bytes.length !== 11 ||
    bytes[0] !== 11 ||
    bytes[9] !== 1 ||
    bytes[10] !== 0 ||
    a.length !== 11 ||
    a[1] !== 'Sysvar1nstructions1111111111111111111111111' ||
    a[8] !== TOKEN ||
    a[9] !== TOKEN ||
    a[10] !== flintProgram ||
    new Set(a).size !== 10
  )
    return;
  const amount = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(
    1,
    true,
  );
  if (!amount) return;
  const leg = bindAccounts(a)(2, 6, 7, 5, 4);
  leg.inputMint = usdc;
  return {
    instruction: 'global_swap',
    inferred: true,
    user: a[0],
    legs: [[leg]],
    args: { amount: String(amount), globalMarket: a[3] },
    validate(input, output, events, authority, inputAuthority) {
      return (
        events.length === 2 &&
        events[0].id === input.id &&
        events[1].id === output.id &&
        input.program === TOKEN &&
        output.program === TOKEN &&
        inputAuthority === a[0] &&
        input.targetOwner === a[3] &&
        authority === a[2] &&
        output.sourceOwner === a[2] &&
        BigInt(input.amount) === amount
      );
    },
  };
}

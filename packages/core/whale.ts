import { bindAccounts, type Layout } from './pool-layout.js';
import { TOKEN } from './types.js';

export const whaleProgram = 'FW6zUqn4iKRaeopwwhwsquTY6ABWLLgjxtrC3VPnaWBf';

// No published IDL for this variant. In observed program-owned market state,
// the two mint/vault pairs begin at offsets 22/54 and 137/169. That snapshot
// corroborates the layout but does not establish historical state. Require
// both executed payments and both signing authorities in each invocation.
export function whaleLayout(bytes: Uint8Array, a: string[]): Layout | undefined {
  if (
    a.length !== 8 ||
    new Set(a).size !== a.length ||
    a[6] !== TOKEN ||
    a[7] !== 'Sysvar1nstructions1111111111111111111111111' ||
    bytes.length !== 41 ||
    (bytes[24] !== 1 && bytes[24] !== 3)
  )
    return;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Anchor global:swap_v2. The trailing quote data can differ from the
  // actual debit. Only the first u64 binds the transferred input here.
  if (data.getBigUint64(0) !== 0x2b04ed0b1ac91e62n || data.getBigUint64(16, true) !== 0n) return;
  const amount = data.getBigUint64(8, true);
  if (!amount) return;
  const leg = bindAccounts(a);
  const trade = bytes[24] === 1 ? leg(0, 1, 3, 4, 2) : leg(0, 2, 4, 3, 1);
  return {
    instruction: 'swap_v2',
    inferred: true,
    user: a[5],
    legs: [[trade]],
    args: { amount: String(amount), directionFlag: bytes[24] },
    validate(input, output, events, authority, inputAuthority) {
      // A router can delegate the user debit. Its authority need not own
      // the recipient's account and must never be treated as the trader.
      return (
        events.length === 2 &&
        events[0].id === input.id &&
        events[1].id === output.id &&
        input.program === TOKEN &&
        output.program === TOKEN &&
        inputAuthority === a[5] &&
        authority === trade.pool &&
        input.targetOwner === trade.pool &&
        output.sourceOwner === trade.pool &&
        BigInt(input.amount) === amount
      );
    },
  };
}

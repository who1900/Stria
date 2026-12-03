import bs58 from 'bs58';
import { bindAccounts, type Layout } from './pool-layout.js';
import { TOKEN, TOKEN22 } from './types.js';

export const NUMERAIRE = 'NUMERUNsFCP3kuNmWZuXtm1AaQCPj9uw6Guv2Ekoi5P';

// Numeraire 0.1.0 IDL. Hinted calls append [u64; 10] and [u8; 10].
// The similarly shaped swap_exact_in_quote is not an execution.
const calls = new Map([
  [0x68688356a1bdb4d8n, 'swap_exact_in'],
  [0x62eff4e910ec2831n, 'swap_exact_in_hinted'],
  [0xfa49652126cf4bb8n, 'swap_exact_out'],
  [0x99d0ce463eea62b6n, 'swap_exact_out_hinted'],
]);

export function numeraireLayout(b: Uint8Array, a: string[]): Layout | undefined {
  if (b.length < 8 || a.length !== 11 || a[9] !== TOKEN || a[10] !== TOKEN22) return;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const instruction = calls.get(view.getBigUint64(0));
  if (!instruction || b.length !== (instruction.endsWith('_hinted') ? 116 : 26)) return;
  // LP mint/burn paths omit a vault. Only dual-vault transfers qualify here.
  if (b[8] === b[9] || a.includes(NUMERAIRE) || new Set(a.slice(0, 7)).size !== 7) return;
  const exactIn = instruction.startsWith('swap_exact_in');
  const exact = view.getBigUint64(10, true),
    limit = view.getBigUint64(18, true);
  return {
    instruction,
    user: a[8],
    args: {
      in_index: b[8],
      out_index: b[9],
      [exactIn ? 'exact_amount_in' : 'exact_amount_out']: String(exact),
      [exactIn ? 'min_amount_out' : 'max_amount_in']: String(limit),
    },
    legs: [[bindAccounts(a)(0, 3, 5, 6, 4, 1, 2)]],
    validate(input, output, events, authority, signer, evidence) {
      // Numeraire can pay out first. Bind each CPI by its accounts and
      // confirm both amounts in the same invocation's Anchor event.
      const paid = BigInt(input.amount),
        received = BigInt(output.amount);
      if (
        events.length !== 2 ||
        signer !== a[8] ||
        authority !== a[0] ||
        input.targetOwner !== a[0] ||
        output.sourceOwner !== a[0] ||
        (exactIn ? paid !== exact || received < limit : received !== exact || paid > limit)
      )
        return false;
      const records = evidence.records()?.data;
      // Both events have a fixed 98-byte Borsh layout.
      if (records?.length !== 1 || !/^[A-Za-z0-9+/]{131}=$/.test(records[0])) return false;
      const bytes = Uint8Array.from(atob(records[0]), (c) => c.charCodeAt(0));
      const event = new DataView(bytes.buffer);
      return (
        event.getBigUint64(0) === (exactIn ? 0x9388d50b96178d98n : 0x47427f7be71de35cn) &&
        event.getBigUint64(8, true) === paid &&
        event.getBigUint64(16, true) === received &&
        event.getBigUint64(24, true) === limit &&
        bs58.encode(bytes.subarray(32, 64)) === a[8] &&
        bytes[64] === b[8] &&
        bytes[65] === b[9] &&
        bs58.encode(bytes.subarray(66)) === a[0]
      );
    },
  };
}

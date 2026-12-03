import { bindAccounts, type Layout } from './pool-layout.js';
import { TOKEN, TOKEN22 } from './types.js';

const pancake = 'HpNfyc2Saw7RKkQd8nEL4khUcuPhQ7WwY1B2qjx8jxFq';
const byreal = 'REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2';
const fusion = 'fUSioN9YKKSa3CUC2YUc4tPkHJ5Y6XW1yz8y6F7qWz9';
const memo = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const token = (p: string) => p === TOKEN || p === TOKEN22;

export const officialClmmSources = new Map<string, string>([
  // Pancake program-owned Anchor IDL CAD7TZySgk4RkqyAkGu3bJFvf8itWsfTtpViRK8TJrKf.
  // IDL and upgrade authorities differ. Both swap variants come from that IDL.
  // Mainnet ID: https://unpkg.com/@pancakeswap/solana-clmm-sdk@0.0.0/dist/index.js
  // swap_v2 also matches https://unpkg.com/@pancakeswap/solana-core-sdk@0.2.1/dist/raydium/clmm/instrument.js.map
  // Solana Anchor registry, amm_v3 0.1.0. SHA-256 of JSON.stringify(response.idl)
  // 661eb632c441b2adb681ecd547fd8cea18e836be2305064e84b14bb90d7efb4c
  [pancake, 'https://idl.solana.com/api/idl?programId=' + pancake],
  [
    byreal,
    'byreal-git/byreal-clmm/blob/6863b33fd0f7874f722e58fe8191009b6061de5d/idl/byreal_clmm.json',
  ],
  [
    fusion,
    'DefiTuna/fusionamm-sdk/blob/683c52d6e9f29b7a696877f798c8bb2bfb439893/target/idl/fusionamm.json',
  ],
]);

// Fusion's remaining_accounts_info is Option<Vec<(AccountsType, u8)>>.
// A single-pool swap accepts transfer hooks A/B and supplemental tick arrays.
function remaining(bytes: DataView, count: number) {
  if (bytes.byteLength < 43) return;
  const tag = bytes.getUint8(42);
  if (!tag) return bytes.byteLength === 43 && count === 0 ? null : undefined;
  if (tag !== 1 || bytes.byteLength < 47) return;
  const n = bytes.getUint32(43, true);
  if (bytes.byteLength !== 47 + 2 * n) return;
  const names = new Map([
    [0, 'TransferHookA'],
    [1, 'TransferHookB'],
    [5, 'SupplementalTickArrays'],
  ]);
  const slices = [];
  for (let i = 47; i < bytes.byteLength; i += 2) {
    const kind = bytes.getUint8(i),
      accounts_type = names.get(kind);
    if (!accounts_type) return;
    names.delete(kind);
    const length = bytes.getUint8(i + 1);
    count -= length;
    slices.push({ accounts_type, length });
  }
  return count === 0 ? { slices } : undefined;
}

export function officialClmm(program: string, bytes: Uint8Array, a: string[]): Layout | undefined {
  if (!officialClmmSources.has(program) || bytes.length < 41 || bytes[40] > 1) return;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = data.getBigUint64(0);
  const swap = tag === 0xf8c69e91e17587c8n;
  const amount = data.getBigUint64(8, true),
    threshold = data.getBigUint64(16, true);
  const sqrt = data.getBigUint64(24, true) | (data.getBigUint64(32, true) << 64n);
  const exactIn = !!bytes[40];
  const common = { amount: String(amount), other_amount_threshold: String(threshold) };
  const leg = bindAccounts(a);
  let layout: Layout, programs: (into: string, out: string) => boolean;
  if (program === fusion) {
    if (!swap || a.length < 14 || !token(a[0]) || !token(a[1]) || a[2] !== memo || bytes[41] > 1)
      return;
    const remaining_accounts_info = remaining(data, a.length - 14);
    if (remaining_accounts_info === undefined) return;
    const a_to_b = !!bytes[41];
    layout = {
      instruction: 'swap',
      user: a[3],
      legs: [[a_to_b ? leg(4, 7, 9, 10, 8, 5, 6) : leg(4, 8, 10, 9, 7, 6, 5)]],
      args: {
        ...common,
        sqrt_price_limit: String(sqrt),
        amount_specified_is_input: exactIn,
        a_to_b,
        remaining_accounts_info,
      },
    };
    programs = (into, out) => into === a[a_to_b ? 0 : 1] && out === a[a_to_b ? 1 : 0];
  } else {
    const instruction = swap
      ? 'swap'
      : tag === 0x2b04ed0b1ac91e62n
        ? 'swap_v2'
        : program === byreal && tag === 0xe52ed584692828e4n
          ? 'swap_v3_dyn'
          : undefined;
    if (!instruction || bytes.length !== 41 || a[8] !== TOKEN || a.length < (swap ? 10 : 13))
      return;
    if (!swap && (a[9] !== TOKEN22 || a[10] !== memo)) return;
    layout = {
      instruction,
      user: a[0],
      legs: [[swap ? leg(2, 3, 5, 6, 4) : leg(2, 3, 5, 6, 4, 11, 12)]],
      args: { ...common, sqrt_price_limit_x64: String(sqrt), is_base_input: exactIn },
    };
    programs = (into, out) => (swap ? into === TOKEN && out === TOKEN : token(into) && token(out));
  }
  const pool = layout.legs[0][0].pool;
  layout.validate = (input, output, events, authority, inputAuthority) => {
    if (
      events.length !== 2 ||
      events[0] !== input ||
      events[1] !== output ||
      inputAuthority !== layout.user ||
      authority !== pool ||
      input.targetOwner !== pool ||
      output.sourceOwner !== pool ||
      !programs(input.program, output.program)
    )
      return false;
    // A price-limited partial fill cannot establish the requested exact amount.
    const paid = BigInt(input.amount),
      received = BigInt(output.amount);
    return exactIn
      ? paid === amount && received >= threshold
      : received === amount && paid <= threshold;
  };
  return layout;
}

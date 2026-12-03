import { bindAccounts, type Layout, type Leg } from './pool-layout.js';
import { SYSTEM, TOKEN, TOKEN22, WSOL } from './types.js';
import { VAULT_LIQUID, vaultBuy, vaultIdl } from './vault-liquid.js';

const spl = 'SwaPpA9LAaLfeLi3a68M4DjnLqgtticKg6CnyNwgAC8';
const orca = 'DjVE6JNiYqPL2QXyCUUh8rNjHrbz9hXHNYt99MQ59qw1';
const dexlab = 'DSwpgjMvXhtGn6BsbqmacdBZyfLj6jSWf3HJpdJtmg6N';
const bonk = 'BSwp6bEBihVLdqJRKGgzjcGLHkcTuzmSo1TQkHepzH8p';
const aldrin = 'AMM55ShdkoGRB5jVYPjWziwk8m5MpwyDgsMWHaMSQWH6';
const omni = 'omnixgS8fnqHfCcTGKWj6JtKjzpJZ1Y5y9pyFkQDkYE';
const denali = 'DNL1tgEj3nJovHw9jtyCCQD3arssCJzkmpDizknwzey4';
const peg = 'pegVkBpfR9GFi5Jaa9YXAHACyM9CzCNvhc5bf8GWNyW';
const binary = 'B72M6nyCLFgWiJtAN4naUTminMiTmyGcEqQHXwVeRdht';
const obsidian = 'HBVw6bZtcCaezhcBrmfyXBSBRWCdv72271xQ4GPvms2z';
const instructions = 'Sysvar1nstructions1111111111111111111111111';

export const extraVenues = new Map<string, [string, string]>([
  [
    spl,
    [
      'SPL Token Swap',
      'solana-labs/solana-program-library/blob/d16da5b913e59c137b2078360f46b74ac323d9bc/token-swap/program/src/instruction.rs',
    ],
  ],
  [
    orca,
    [
      'Orca V1',
      'orca-so/typescript-sdk/blob/c57a4aaa4ca625153365a2b834fb21493dfe992d/src/public/utils/web3/instructions/pool-instructions.ts',
    ],
  ],
  [dexlab, ['DexLab', '']],
  [bonk, ['BonkSwap', 'https://idl.solana.com/api/idl?programId=' + bonk]],
  [aldrin, ['Aldrin', 'https://unpkg.com/@aldrin_exchange/sdk@0.4.51/dist/esm/pools/pool.js']],
  [
    omni,
    [
      'Omnipair',
      'omnipair/omnipair-rs/blob/32a6d1691ed8fad156f1014b21661bdd07b6a193/programs/omnipair/src/instructions/spot/swap.rs',
    ],
  ],
  [denali, ['Denali', '']],
  [VAULT_LIQUID, ['The Vault', vaultIdl]],
  [peg, ['Sanctum Prop S', '']],
  [binary, ['BinaryFi', '']],
  [obsidian, ['Obsidian', '']],
]);
const token = (p: string) => p === TOKEN || p === TOKEN22;

export const usesSwapLimit = (program: string) =>
  program === spl || program === orca || program === dexlab;

export function extraLayout(program: string, b: Uint8Array, a: string[]): Layout | undefined {
  if (b.length < 8) return;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u64 = (i: number) => v.getBigUint64(i, true);
  const swap = v.getBigUint64(0) === 0xf8c69e91e17587c8n;
  const leg = bindAccounts(a);
  if (program === VAULT_LIQUID) {
    const buy = vaultBuy(program, b, a);
    if (!buy) return;
    return {
      instruction: 'buy_lst',
      user: buy.user,
      args: {
        lst_amount: String(buy.amount),
        ...(buy.maximum === undefined ? {} : { maximum_lamports_in: String(buy.maximum) }),
      },
      legs: [
        [
          {
            pool: buy.pool,
            source: buy.userSource,
            into: buy.buffer,
            out: buy.lstVault,
            target: buy.userDestination,
            inputMint: WSOL,
            outputMint: buy.lstMint,
          },
        ],
      ],
      validate(input, output, events, authority, signer) {
        return (
          events.length === 2 &&
          events[0] === input &&
          events[1] === output &&
          input.program === TOKEN &&
          output.program === TOKEN &&
          signer === buy.user &&
          authority === buy.pool &&
          input.targetOwner === buy.pool &&
          output.sourceOwner === buy.pool &&
          output.amount === String(buy.amount) &&
          (buy.maximum === undefined || BigInt(input.amount) <= buy.maximum)
        );
      },
    };
  }
  // Observed program-owned market layouts. BinaryFi stores authority, mints
  // and vaults at offsets 10,42,74,106,138. Obsidian stores mints/vaults at
  // 80,112,144,176 and each vault signs for itself. The wire formats remain
  // inferred. Require one unambiguous direction and both settled CPIs.
  if (program === binary || program === obsidian) {
    const isBinary = program === binary;
    if (isBinary) {
      if (
        !(
          (b.length === 17 && a.length === 15) ||
          (b.length === 18 && a.length === 16 && b[17] === 2)
        ) ||
        b[0] !== 8 ||
        u64(9) !== 0n ||
        a[12] !== instructions
      )
        return;
    } else {
      // Obsidian's optional trailing byte occurs with both trade directions.
      // Only accept observed encodings. The actual mint/vault pairs determine
      // direction, independently of the flag and of the Jupiter plan.
      const compact = b.length === 9 && a.length === 13;
      const flagged = b.length === 10 && a.length === 14 && b[9] <= 1;
      if (b[0] !== 12 || (!compact && !flagged) || a[10] !== instructions) return;
    }
    const m = isBinary ? 4 : 6,
      t = isBinary ? 10 : 8;
    if (!token(a[t]) || !token(a[t + 1])) return;
    const amount = String(u64(1));
    return {
      instruction: 'swap',
      user: a[0],
      inferred: true,
      args: { amount_in: amount },
      legs: [
        isBinary
          ? [leg(2, 8, 6, 7, 9, 4, 5), leg(2, 8, 7, 6, 9, 5, 4)]
          : [leg(1, 4, 2, 3, 5, 6, 7), leg(1, 4, 3, 2, 5, 7, 6)],
      ],
      validate(input, output, events, authority, signer) {
        const reverse = input.asset.mint !== a[m];
        const owner = isBinary ? a[3] : output.source;
        return (
          events.length === 2 &&
          events[0] === input &&
          events[1] === output &&
          input.amount === amount &&
          signer === a[0] &&
          authority === owner &&
          input.targetOwner === (isBinary ? a[3] : input.target) &&
          output.sourceOwner === owner &&
          input.program === a[t + (reverse ? 1 : 0)] &&
          output.program === a[t + (reverse ? 0 : 1)]
        );
      },
    };
  }
  // SPL's checked_ceil_div recomputes the source reserve after rounding
  // the destination. The instruction caps the debit; the CPI settles it.
  const capped = usesSwapLimit(program);
  // A CPI authority can be a delegate. Bind it to the signer account, then
  // independently check ownership of both vaults against the pool authority.
  const trade = (
    pair: Leg,
    user: string,
    owner: string,
    amount: bigint,
    minimum?: bigint,
    referral?: { target: string; owner: string },
  ): Layout => ({
    instruction: 'swap',
    user,
    legs: [[pair]],
    args: {
      [capped ? 'maximum_amount_in' : 'amount_in']: String(amount),
      ...(minimum === undefined ? {} : { minimum_amount_out: String(minimum) }),
    },
    inferred: program === dexlab || program === peg || program === denali,
    feeTargets: referral ? [referral.target] : [],
    validate(input, output, events, authority, signer) {
      if (
        !owner ||
        authority !== owner ||
        signer !== user ||
        input.targetOwner !== owner ||
        output.sourceOwner !== owner ||
        (capped ? BigInt(input.amount) > amount : BigInt(input.amount) !== amount) ||
        BigInt(output.amount) < (minimum ?? 0n) ||
        events[0] !== input ||
        events[1] !== output
      )
        return false;
      if (program === omni) {
        if (!token(input.program) || !token(output.program)) return false;
      } else if (program === dexlab) {
        if (input.program !== a[11] || output.program !== a[12]) return false;
      } else if (program === denali) {
        if (input.program !== a[6 + b[8]] || output.program !== a[7 - b[8]]) return false;
      } else if (input.program !== TOKEN || output.program !== TOKEN) return false;
      if (events.length === 2) return true;
      const fee = events[2];
      return (
        events.length === 3 &&
        !!referral &&
        fee.program === output.program &&
        fee.asset.id === output.asset.id &&
        fee.source === output.source &&
        fee.sourceOwner === owner &&
        fee.target === referral.target &&
        fee.targetOwner === referral.owner
      );
    },
  });

  // The original Orca SDK uses SPL directly. DexLab matches the multi-token
  // layout, but lacks an independently verified deployment schema.
  if (
    (program === spl || program === orca) &&
    b.length === 17 &&
    b[0] === 1 &&
    [10, 11].includes(a.length) &&
    a[9] === TOKEN
  )
    return trade(leg(0, 3, 4, 5, 6), a[2], a[1], u64(1), u64(9));
  if (
    program === dexlab &&
    b.length === 17 &&
    b[0] === 1 &&
    [14, 15].includes(a.length) &&
    a.slice(11, 14).every(token)
  )
    return trade(leg(0, 3, 4, 5, 6, 9, 10), a[2], a[1], u64(1), u64(9));
  if (
    program === omni &&
    swap &&
    b.length === 24 &&
    a.length === 14 &&
    a[10] === TOKEN &&
    a[11] === TOKEN22 &&
    a[13] === program
  )
    return trade(leg(0, 5, 3, 4, 6, 7, 8), a[9], a[0], u64(8), u64(16));
  if (
    program === aldrin &&
    swap &&
    b.length === 25 &&
    b[24] <= 1 &&
    a.length === 10 &&
    a[9] === TOKEN
  ) {
    const ask = b[24] === 1;
    const l = trade(ask ? leg(0, 7, 3, 4, 8) : leg(0, 8, 4, 3, 7), a[6], a[1], u64(8), u64(16));
    return { ...l, args: { ...l.args, side: ask ? 'ask' : 'bid' } };
  }
  // BonkSwap Anchor IDL v0.1.1. A separate referral payout is never
  // part of the user's proceeds, including when the transfer is zero.
  if (
    program === bonk &&
    swap &&
    b.length === 33 &&
    b[32] <= 1 &&
    a.length === 17 &&
    a[13] === SYSTEM &&
    a[14] === TOKEN &&
    a[15] === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' &&
    a[16] === 'SysvarRent111111111111111111111111111111111'
  ) {
    const xToY = b[32] === 1;
    const l = trade(
      xToY ? leg(1, 6, 4, 5, 7, 2, 3) : leg(1, 7, 5, 4, 6, 3, 2),
      a[8],
      a[12],
      u64(8),
      undefined,
      { target: a[xToY ? 10 : 9], owner: a[11] },
    );
    return {
      ...l,
      args: { ...l.args, price_limit: String((u64(24) << 64n) | u64(16)), x_to_y: xToY },
    };
  }
  // Only the observed payloads are supported. Do not assign semantics
  // to trailing zero bytes without a published schema.
  if (
    program === denali &&
    b.length === 25 &&
    v.getBigUint64(0) === 0x68688356a1bdb4d8n &&
    b[8] <= 1 &&
    u64(17) === 0n &&
    a.length === 14 &&
    token(a[6]) &&
    token(a[7]) &&
    a[13] === program
  )
    return {
      ...trade(b[8] ? leg(1, 11, 5, 4, 10, 3, 2) : leg(1, 10, 4, 5, 11, 2, 3), a[0], a[1], u64(9)),
      instruction: 'swap_exact_in',
    };
  // Per-LST state is account 4. The shared vault authority (6) is not a pool.
  if (
    program === peg &&
    b.length === 17 &&
    b[0] === 0 &&
    u64(9) === 0n &&
    a.length === 8 &&
    a[7] === TOKEN
  )
    return trade({ ...leg(4, 0, 1, 3, 2), inputMint: WSOL }, a[5], a[6], u64(1));
}

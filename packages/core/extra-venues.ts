import bs58 from 'bs58';
import { bindAccounts, type Layout, type Leg } from './pool-layout.js';
import { SYSTEM, TOKEN, TOKEN22, WSOL, type Event } from './types.js';
import { VAULT_LIQUID, vaultBuy, vaultIdl } from './vault-liquid.js';
import { NUMERAIRE, numeraireLayout } from './numeraire.js';

const solfi = 'SoLFiHG9TfgtdUXUjWAxi3LtvYuFyDLVhBWxdMZxyCe';
const lifinity = '2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c';
const spl = 'SwaPpA9LAaLfeLi3a68M4DjnLqgtticKg6CnyNwgAC8';
const orca = 'DjVE6JNiYqPL2QXyCUUh8rNjHrbz9hXHNYt99MQ59qw1';
export const orcaV2 = '9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP';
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
  [
    orcaV2,
    [
      'Orca Token Swap',
      'orca-so/typescript-sdk/blob/c57a4aaa4ca625153365a2b834fb21493dfe992d/src/public/utils/web3/instructions/pool-instructions.ts',
    ],
  ],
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
  [solfi, ['SolFi', '']],
  [lifinity, ['Lifinity V2', '']],
  [obsidian, ['Obsidian', '']],
  [NUMERAIRE, ['Perena Numeraire', 'https://idl.solana.com/api/idl?programId=' + NUMERAIRE]],
]);
const token = (p: string) => p === TOKEN || p === TOKEN22;

export const usesSwapLimit = (program: string) =>
  program === spl || program === orca || program === orcaV2 || program === dexlab;

export function extraLayout(program: string, b: Uint8Array, a: string[]): Layout | undefined {
  if (b.length < 8) return;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u64 = (i: number) => v.getBigUint64(i, true);
  const swap = v.getBigUint64(0) === 0xf8c69e91e17587c8n;
  const leg = bindAccounts(a);
  // Legacy SolFi swap v1. The direction byte selects both user accounts and
  // vaults. Require the actual transfers and the pool's vault authority.
  if (
    program === solfi &&
    b.length === 18 &&
    b[0] === 7 &&
    b[17] <= 1 &&
    a.length === 8 &&
    a[6] === TOKEN &&
    a[7] === instructions
  ) {
    return {
      instruction: 'swap',
      user: a[0],
      legs: [[b[17] ? leg(1, 5, 3, 2, 4) : leg(1, 4, 2, 3, 5)]],
      validate: (input, output) =>
        BigInt(input.amount) === u64(1) &&
        input.targetOwner === a[1] &&
        output.sourceOwner === a[1],
    };
  }
  // Lifinity's authority PDA is account zero, distinct from the pool state.
  if (program === lifinity && swap && b.length === 24 && a.length === 13 && a[9] === TOKEN) {
    return {
      instruction: 'swap',
      user: a[2],
      legs: [[leg(1, 3, 5, 6, 4)]],
      validate: (input, output) =>
        BigInt(input.amount) === u64(8) &&
        input.targetOwner === a[0] &&
        output.sourceOwner === a[0],
    };
  }
  if (program === NUMERAIRE) return numeraireLayout(b, a);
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
        !((b.length === 17 && a.length === 15) || (b.length === 18 && a.length === 16)) ||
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
    if (isBinary && new Set(a.slice(2, 10)).size !== 8) return;
    const amount = String(u64(1));
    return {
      instruction: 'swap',
      user: a[0],
      inferred: true,
      args: { amount_in: amount, ...(isBinary && b.length === 18 ? { opaque_tag: b[17] } : {}) },
      legs: [
        isBinary
          ? [leg(2, 8, 6, 7, 9, 4, 5), leg(2, 8, 7, 6, 9, 5, 4)]
          : [leg(1, 4, 2, 3, 5, 6, 7), leg(1, 4, 3, 2, 5, 7, 6)],
      ],
      validate(input, output, events, authority, signer, evidence) {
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
          output.program === a[t + (reverse ? 0 : 1)] &&
          (!isBinary ||
            b.length === 17 ||
            binaryReturn(evidence.records()?.returns, b[17], reverse, input, output))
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
    validate(input, output, events, authority, signer, evidence) {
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
        if (
          u64(17) !== 0n &&
          (u64(17) !== BigInt(output.amount) ||
            !denaliEvent(evidence.children(), a, input, output, evidence.slot))
        )
          return false;
      } else if (input.program !== TOKEN || output.program !== TOKEN) return false;
      if (events.length === 2) return true;
      const fee = events[2];
      return (
        events.length === 3 &&
        !!referral &&
        (fee.target !== output.target || fee.amount === '0') &&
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
    (program === spl || program === orca || program === orcaV2) &&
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
  // A nonzero trailing value needs independent evidence from the emitted
  // settlement below. Its instruction semantics remain undocumented.
  if (
    program === denali &&
    b.length === 25 &&
    v.getBigUint64(0) === 0x68688356a1bdb4d8n &&
    b[8] <= 1 &&
    a.length === 14 &&
    token(a[6]) &&
    token(a[7]) &&
    a[13] === program
  )
    return {
      ...trade(b[8] ? leg(1, 11, 5, 4, 10, 3, 2) : leg(1, 10, 4, 5, 11, 2, 3), a[0], a[1], u64(9)),
      args: { amount_in: String(u64(9)), opaque_value: String(u64(17)) },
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

// An unknown field is never interpreted as a direction or price. Only use
// layouts whose fixed accounts and independently emitted execution agree.
function binaryReturn(
  records: string[] | undefined,
  tag: number,
  reverse: boolean,
  input: Event,
  output: Event,
) {
  if (records?.length !== 1 || !/^[A-Za-z0-9+/]{159}=$/.test(records[0])) return false;
  const bytes = Uint8Array.from(atob(records[0]), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  // Inferred return layout. The final instruction byte is echoed at 116.
  // Check both quantities and the actual direction against the vault mints.
  return (
    bytes.length === 119 &&
    bytes[0] === 0 &&
    bytes[1] === Number(reverse) &&
    bytes[116] === tag &&
    bytes[118] === 1 &&
    view.getBigUint64(2, true) === BigInt(input.amount) &&
    view.getBigUint64(10, true) === BigInt(output.amount)
  );
}
function denaliEvent(
  children: { accounts: string[]; data: string }[],
  accounts: string[],
  input: Event,
  output: Event,
  slot: number,
) {
  const records = children.filter((c) => c.accounts.length === 1 && c.accounts[0] === accounts[12]);
  if (records.length !== 1) return false;
  const bytes = bs58.decodeUnsafe(records[0].data);
  if (!bytes || bytes.length !== 105) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    view.getBigUint64(0) === 0xe445a52e51cb9a1dn &&
    view.getBigUint64(8) === 0x96a61ae11c59264fn &&
    bs58.encode(bytes.slice(16, 48)) === accounts[1] &&
    bs58.encode(bytes.slice(48, 80)) === accounts[0] &&
    bytes[80] === Number(input.asset.mint !== accounts[2]) &&
    view.getBigUint64(81, true) === BigInt(input.amount) &&
    view.getBigUint64(89, true) === BigInt(output.amount) &&
    view.getBigUint64(97, true) === BigInt(slot)
  );
}

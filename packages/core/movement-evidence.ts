import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { SYSTEM, TOKEN, TOKEN22, type Event, type NormalizedTransaction } from './types.js';

const kamino = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
const squads = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
const stakePool = 'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy';
const supportedPrograms = new Set([kamino, squads, stakePool]);
const kaminoIdl =
  'https://github.com/Kamino-Finance/klend-sdk/blob/6a26d6f1b5afb29953ffd139ee8c0c4ca5f26ce6/src/idl/klend.json';
const squadsIdl =
  'https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/sdk/multisig/idl/squads_multisig_program.json';
const stakeLayout =
  'https://github.com/solana-program/stake-pool/blob/6dd984ba73c72d2f37bc8b916aed7449a1aa50d9/program/src/instruction.rs';
type Evidence = NonNullable<Event['movementEvidence']>[number];
type Context = {
  evidence: Evidence;
  source?: string;
  target?: string;
  amount?: string;
  depth: number;
};
const discriminator = (name: string) =>
  createHash('sha256')
    .update('global:' + name)
    .digest('hex')
    .slice(0, 16);
const vaultExecute = discriminator('vault_transaction_execute');
// Token accounts for the actual principal transfer in the published KLend IDL.
// V2 appends optional farm accounts after the original transfer accounts.
const lendingLayouts = new Map<
  string,
  { name: string; role: Evidence['role']; from: number; to: number }
>();
const principal = [
  ['deposit_obligation_collateral', 'collateral-deposit', 5, 4],
  ['deposit_reserve_liquidity_and_obligation_collateral', 'collateral-deposit', 9, 6],
  ['withdraw_obligation_collateral', 'collateral-withdraw', 5, 6],
  ['withdraw_obligation_collateral_and_redeem_reserve_collateral', 'collateral-withdraw', 8, 9],
  ['borrow_obligation_liquidity', 'lending-borrow', 6, 8],
  ['repay_obligation_liquidity', 'lending-repay', 6, 5],
] as const;
for (const [instruction, role, from, to] of principal) {
  for (const name of [instruction, instruction + '_v2']) {
    lendingLayouts.set(discriminator(name), { name, role, from, to });
  }
}

function invocation(
  program: string,
  ix: any,
  keys: string[],
  path: string,
  depth: number,
): Context | undefined {
  if (!supportedPrograms.has(program) || !ix.data) return;
  const bytes = Buffer.from(bs58.decode(ix.data));
  const tag = bytes.subarray(0, 8).toString('hex');
  const account = (i: number) =>
    typeof ix.accounts?.[i] === 'number' ? keys[ix.accounts[i]] : ix.accounts?.[i];
  if (program === kamino) {
    const layout = lendingLayouts.get(tag);
    if (bytes.length !== 16 || !layout || !account(layout.from) || !account(layout.to)) return;
    return {
      depth,
      source: account(layout.from),
      target: account(layout.to),
      evidence: {
        role: layout.role,
        instruction: layout.name,
        source: kaminoIdl,
        path,
        address: account(
          layout.role === 'collateral-deposit' || layout.role === 'lending-repay'
            ? layout.to
            : layout.from,
        ),
      },
    };
  }
  if (program === squads && bytes.length === 8 && tag === vaultExecute && account(3)) {
    return {
      depth,
      evidence: {
        role: 'multisig-execution',
        instruction: 'vault_transaction_execute',
        path,
        source: squadsIdl,
        multisigConfig: account(0), // The signer and the configuration are separate accounts.
      },
    };
  }
  if (
    program === stakePool &&
    ((bytes[0] === 14 && bytes.length === 9) || (bytes[0] === 25 && bytes.length === 17)) &&
    account(8) === SYSTEM &&
    account(3) &&
    account(2)
  ) {
    return {
      depth,
      source: account(3),
      target: account(2),
      amount: bytes.readBigUInt64LE(1).toString(),
      evidence: {
        role: 'staking-deposit',
        instruction: bytes[0] === 14 ? 'DepositSol' : 'DepositSolWithSlippage',
        path,
        source: stakeLayout,
        address: account(2),
      },
    };
  }
}

export function needsMovementEvidence(tx: NormalizedTransaction) {
  return (
    !tx.failed &&
    !tx.movementDecoderVersion &&
    (tx.instructionPrograms
      ? tx.instructionPrograms.some((p) => supportedPrograms.has(p))
      : tx.balances.some((b) => supportedPrograms.has(b.account)))
  );
}

// The same decoder handles fresh RPC records and hash-verified evidence in saved maps.
// Only direct executed children qualify. An unknown inner depth ends the known CPI scope.
export function decodeMovementEvidence(tx: NormalizedTransaction, raw: any) {
  if (!needsMovementEvidence(tx)) return;
  const message = raw.transaction.message;
  const keys = message.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof message.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  const signers = new Set<string>(
    message.accountKeys
      .filter((k: any, i: number) =>
        typeof k === 'string' ? i < message.header?.numRequiredSignatures : k.signer === true,
      )
      .map((k: any) => k.pubkey ?? k),
  );
  const byPath = new Map(tx.events.filter((e) => e.kind === 'transfer').map((e) => [e.path, e]));
  const inner = new Map<number, any[]>(
    (raw.meta.innerInstructions ?? []).map((group: any) => [group.index, group.instructions]),
  );
  for (const [i, top] of message.instructions.entries()) {
    const stack: Context[] = [];
    const rows = [top, ...(inner.get(i) ?? [])];
    for (const [j, ix] of rows.entries()) {
      const program = ix.programId ?? keys[ix.programIdIndex];
      const path = j === 0 ? String(i) : i + '.' + (j - 1);
      const depth = j === 0 ? 1 : ix.stackHeight;
      if (depth == null) stack.length = 0;
      else while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
      const parent = stack.at(-1);
      const event = byPath.get(path);
      if (event) {
        const token = program === TOKEN || program === TOKEN22;
        const info = ix.parsed?.info;
        if (
          parent &&
          depth === parent.depth + 1 &&
          (parent.evidence.role === 'staking-deposit'
            ? program === SYSTEM
            : token || (parent.evidence.role === 'multisig-execution' && program === SYSTEM)) &&
          (!parent.source || parent.source === event.source) &&
          (!parent.target || parent.target === event.target) &&
          (parent.amount === undefined || parent.amount === event.amount)
        ) {
          const authority = token
            ? info?.authority
            : ix.parsed?.type === 'transfer'
              ? event.source
              : undefined;
          // A direct CPI from an outer Squads execution can sign for its own PDAs.
          // Attribute the source only when that authority is the actual source/owner.
          const squadsSource =
            parent.evidence.role === 'multisig-execution' &&
            parent.depth === 1 &&
            signers.size > 0 &&
            authority &&
            !signers.has(authority) &&
            [event.source, event.sourceOwner].includes(authority);
          (event.movementEvidence ??= []).push(
            squadsSource ? { ...parent.evidence, address: authority } : parent.evidence,
          );
        }
      }
      if (depth != null) {
        const context = invocation(program, ix, keys, path, depth);
        if (context) stack.push(context);
      }
    }
  }
  tx.movementDecoderVersion = 1;
}

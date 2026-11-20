import bs58 from 'bs58';
import type { NormalizedTransaction } from './types.js';

export const OKX_ROUTER = '6m2CDdhRgxpH4WjvdzxAYbGxwdGUz5MziiL5jek2kBma';
const source =
  'https://github.com/okxlabs/Web3-DEX-Router-Solana-V1/blob/main/programs/dex-solana/src/instructions/swap_v3.rs';

// Match the outer Anchor instruction, then verify both token accounts against actual transfers.
export function decodeOkxSwap(tx: NormalizedTransaction, raw: any) {
  if (tx.failed || !tx.instructionPrograms?.includes(OKX_ROUTER)) return;
  const msg = raw.transaction.message;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  for (const [index, ix] of msg.instructions.entries()) {
    if (
      (ix.programId ?? keys[ix.programIdIndex]) !== OKX_ROUTER ||
      !ix.data ||
      Buffer.from(bs58.decode(ix.data)).subarray(0, 8).toString('hex') !== 'f0e02621b01ff1af'
    )
      continue;
    const path = String(index),
      id = tx.signature + ':action:' + path;
    if (tx.actions.some((a) => a.id === id)) continue;
    const accounts = ix.accounts.map((k: any) => (typeof k === 'number' ? keys[k] : k));
    const [user, src, dst, fromMint, toMint] = accounts;
    if (!toMint || fromMint === toMint) continue;
    const flows = tx.events.filter((e) => e.kind === 'transfer' && e.path.startsWith(path + '.'));
    const inputs = flows.filter(
      (e) => e.source === src && e.sourceOwner === user && e.asset.mint === fromMint,
    );
    const outputs = flows.filter((e) => e.target === dst && e.asset.mint === toMint);
    if (
      !inputs.length ||
      !outputs.length ||
      inputs.some((i) => outputs.some((o) => o.ordinal <= i.ordinal))
    )
      continue;
    const boundary = [...inputs, ...outputs];
    if (boundary.some((e) => e.actionId)) continue;
    tx.actions.push({
      id,
      signature: tx.signature,
      path,
      program: OKX_ROUTER,
      protocol: 'OKX DEX Router',
      kind: 'swap',
      instruction: 'swap_v3',
      accounts: {
        user,
        user_source: src,
        user_destination: dst,
        ...(accounts[7] && accounts[7] !== OKX_ROUTER ? { sa_authority: accounts[7] } : {}),
      },
      args: {},
      source,
      eventIds: boundary.map((e) => e.id),
      swap: { owner: user, input: inputs.map((e) => e.id), output: outputs.map((e) => e.id) },
    });
    for (const e of boundary) e.actionId = id;
  }
}

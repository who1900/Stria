import { SYSTEM, TOKEN, WSOL } from './types.js';

export const VAULT_LIQUID = '2rU1oCHtQ7WJUvy15tKtFvxdYNNSc3id7AzUcjeFSddo';
export const vaultIdl =
  'https://github.com/SolanaVault/liquid-unstaker-client/blob/b4ab3ee905e1d4505cea6ce714281db53091d2f9/programs/liquid-unstaker/idls/liquid_unstaker.json';

// The same instruction names the temporary WSOL buffer and the SOL vault
// receiving its close. Keep settlement and native accounting on one schema.
export function vaultBuy(program: string, data: Uint8Array, a: string[]) {
  if (
    program !== VAULT_LIQUID ||
    !((data.length === 17 && data[16] === 0) || (data.length === 25 && data[16] === 1))
  )
    return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (
    view.getBigUint64(0) !== 0x3861528a72ba350cn ||
    a.length !== 17 ||
    !a.every(Boolean) ||
    a[5] === WSOL ||
    a[6] !== WSOL ||
    a[13] !== TOKEN ||
    a[14] !== 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' ||
    a[15] !== SYSTEM ||
    a[16] !== 'SysvarC1ock11111111111111111111111111111111' ||
    new Set([a[1], a[3], a[4], a[9], a[11]]).size !== 5
  )
    return;
  const amount = view.getBigUint64(8, true);
  if (!amount) return;
  return {
    pool: a[0],
    lstVault: a[1],
    user: a[2],
    userSource: a[3],
    userDestination: a[4],
    lstMint: a[5],
    solVault: a[9],
    managerFeeAccount: a[10],
    buffer: a[11],
    amount,
    maximum: data[16] ? view.getBigUint64(17, true) : undefined,
  };
}

import bs58 from 'bs58';
import { SYSTEM } from './types.js';

type Operation = {
  path: string;
  account: string;
  status: 'applied' | 'failed-transaction' | 'unknown';
};
export type NonceOperation = Operation &
  (
    | { kind: 'advance'; authority: string; usage: 'candidate' | 'ordinary'; blockhash?: string }
    | { kind: 'initialize'; authority: string }
    | { kind: 'authorize'; authority: string; newAuthority: string }
    | { kind: 'withdraw'; authority: string; destination: string; lamports: string }
    | { kind: 'upgrade' }
  );

export type NonceCheck = {
  account: string;
  blockhash: string;
  slot: number;
  failed: boolean;
} & (
  | { result: 'recent'; parentSlot: number }
  | { result: 'unknown'; reason: string }
  | {
      result: 'derived';
      previousSignature: string;
      previousSlot: number;
      previousFailed: boolean;
      parentSlot: number;
      parentHash: string;
    }
);

// SystemInstruction bincode tags and the corresponding Agave jsonParsed fields.
// https://github.com/anza-xyz/agave/blob/master/transaction-status/src/parse_system.rs
function unpack(ix: any, keys: string[]) {
  if (ix.parsed) return ix.parsed;
  if (!ix.data || !Array.isArray(ix.accounts)) return;
  let bytes: Uint8Array;
  try {
    bytes = bs58.decode(ix.data);
  } catch {
    return;
  }
  if (bytes.length < 4) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const a = ix.accounts.map((v: number | string) => (typeof v === 'number' ? keys[v] : v));
  const nonceAccount = a[0];
  switch (view.getUint32(0, true)) {
    case 4:
      if (bytes.length === 4 && a.length >= 3)
        return {
          type: 'advanceNonce',
          info: { nonceAccount, recentBlockhashesSysvar: a[1], nonceAuthority: a[2] },
        };
      break;
    case 5:
      if (bytes.length === 12 && a.length >= 5)
        return {
          type: 'withdrawFromNonce',
          info: {
            nonceAccount,
            destination: a[1],
            nonceAuthority: a[4],
            lamports: String(view.getBigUint64(4, true)),
          },
        };
      break;
    case 6:
      if (bytes.length === 36 && a.length >= 3)
        return {
          type: 'initializeNonce',
          info: { nonceAccount, nonceAuthority: bs58.encode(bytes.subarray(4)) },
        };
      break;
    case 7:
      if (bytes.length === 36 && a.length >= 2)
        return {
          type: 'authorizeNonce',
          info: {
            nonceAccount,
            nonceAuthority: a[1],
            newAuthorized: bs58.encode(bytes.subarray(4)),
          },
        };
      break;
    case 12:
      if (bytes.length === 4) return { type: 'upgradeNonce', info: { nonceAccount } };
  }
}

export function nonceOperations(
  raw: any,
  keys: string[],
  rows: { ix: any; path: string }[],
): NonceOperation[] {
  const result: NonceOperation[] = [];
  const msg = raw.transaction.message;
  const status: Operation['status'] =
    raw.meta?.err === null
      ? 'applied'
      : raw.meta?.err === undefined
        ? 'unknown'
        : 'failed-transaction';
  for (const { ix, path } of rows) {
    if ((ix.programId ?? keys[ix.programIdIndex]) !== SYSTEM) continue;
    const parsed = unpack(ix, keys);
    const info = parsed?.info,
      account = info?.nonceAccount;
    if (!account || !keys.includes(account)) continue;
    const common = { path, account, status };
    if (parsed.type === 'upgradeNonce') {
      result.push({ ...common, kind: 'upgrade' });
      continue;
    }
    const authority = info.nonceAuthority;
    if (!authority || typeof authority !== 'string') continue;
    if (parsed.type === 'initializeNonce') {
      result.push({ ...common, kind: 'initialize', authority });
      continue;
    }
    if (!keys.includes(authority)) continue;
    if (parsed.type === 'authorizeNonce' && typeof info.newAuthorized === 'string')
      result.push({ ...common, kind: 'authorize', authority, newAuthority: info.newAuthorized });
    if (parsed.type === 'withdrawFromNonce' && keys.includes(info.destination)) {
      const n = info.lamports;
      if (
        (typeof n === 'number' && !Number.isSafeInteger(n)) ||
        !/^\d{1,20}$/.test(String(n)) ||
        BigInt(n) > 0xffffffffffffffffn
      )
        throw new Error('Invalid nonce withdrawal amount at instruction ' + path);
      result.push({
        ...common,
        kind: 'withdraw',
        authority,
        destination: info.destination,
        lamports: String(BigInt(n)),
      });
    }
    if (parsed.type === 'advanceNonce') {
      // The runtime tries a recent blockhash first. Position zero only makes
      // durable use possible. Failed transactions may still consume a nonce.
      const marker =
        path === '0' &&
        info.recentBlockhashesSysvar === 'SysvarRecentB1ockHashes11111111111111111111' &&
        msg.accountKeys[keys.indexOf(account)]?.writable !== false &&
        msg.accountKeys[keys.indexOf(authority)]?.signer !== false;
      result.push({
        ...common,
        kind: 'advance',
        authority,
        usage: marker ? 'candidate' : 'ordinary',
        ...(marker && msg.recentBlockhash ? { blockhash: msg.recentBlockhash } : {}),
      });
    }
  }
  return result;
}

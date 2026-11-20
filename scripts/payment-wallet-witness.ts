import { readFileSync } from 'node:fs';
import { Provider } from '../apps/api/provider.js';

// The archival CSV does not identify SOL reliably. Only accept a mainnet
// wallet that signed a successful native payment from its own address.
const candidates: string[] = JSON.parse(readFileSync(0, 'utf8'));
const provider = new Provider(5 + candidates.length * 30);
const witnesses: Record<string, string> = {};
for (const address of candidates) {
  const signatures = await provider.rpc('getSignaturesForAddress', [
    address, { limit: 8, commitment: 'finalized' },
  ]);
  for (const entry of signatures) {
    if (entry.err) continue;
    const tx = await provider.rpc('getTransaction', [
      entry.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
    ]);
    const message = tx?.transaction.message;
    if (!message || !tx.meta || tx.meta.err) continue;
    if (message.accountKeys.some((k: any) => k.signer && k.pubkey === address) &&
        message.instructions.some((ix: any) => ix.program === 'system' &&
          ix.parsed?.type === 'transfer' && ix.parsed.info.source === address &&
          Number(ix.parsed.info.lamports) > 0)) {
      witnesses[address] = entry.signature;
      break;
    }
  }
}
process.stdout.write(JSON.stringify(witnesses));

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

// Rebuild the small wire schema from the program-owned Anchor IDL. Pin the
// exact publication so changing enum order cannot silently change old replays.
const program = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const source = 'https://idl.solana.com/api/idl?programId=' + program;
const account = 'C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa';
const sha256 = 'a71ee19aaf9b32893e9f297d2dcd25fc6cb04dad888a783714088471126de988';
const file = process.argv[2];
const { idl } = file ? JSON.parse(readFileSync(file, 'utf8')) : await (await fetch(source)).json();
if (
  idl?.address !== program ||
  createHash('sha256').update(JSON.stringify(idl)).digest('hex') !== sha256
)
  throw Error('Jupiter IDL changed. Review the new program schema before updating the pin.');
const instructions = idl.instructions
  .filter((ix: any) => ix.name.includes('route'))
  .map(({ name, discriminator, accounts, args }: any) => ({
    name,
    discriminator,
    accounts: accounts.map(({ name, address }: any) => ({ name, address })),
    args,
  }));
const events = idl.events.filter((e: any) => ['SwapEvent', 'SwapsEvent'].includes(e.name));
const types = idl.types.map(({ name, type }: any) => ({ name, type }));
writeFileSync(
  'packages/core/jupiter-schema.json',
  JSON.stringify({ program, source, account, sha256, instructions, events, types }) + '\n',
);

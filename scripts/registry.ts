import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import type { ProgramSpec } from '../packages/core/idl.js';
const programs: ProgramSpec[] = [],
  sources: Record<string, string> = {};
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const discriminator = (s: string) =>
  Array.from(
    createHash('sha256')
      .update('global:' + snake(s))
      .digest()
      .subarray(0, 8),
  );
async function text(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const s = await r.text();
  sources[url] = createHash('sha256').update(s).digest('hex');
  return s;
}
// Read literal TypeScript IDLs through the AST. Never execute downloaded source code.
function literal(n: ts.Node): any {
  if (ts.isObjectLiteralExpression(n))
    return Object.fromEntries(
      n.properties.map((p) => {
        if (!ts.isPropertyAssignment(p)) throw new Error('Non-literal IDL');
        return [p.name.getText().replace(/^['"]|['"]$/g, ''), literal(p.initializer)];
      }),
    );
  if (ts.isArrayLiteralExpression(n)) return n.elements.map(literal);
  if (ts.isStringLiteral(n) || ts.isNumericLiteral(n))
    return ts.isNumericLiteral(n) ? Number(n.text) : n.text;
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (n.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isAsExpression(n)) return literal(n.expression);
  throw new Error('Non-literal IDL value');
}
function fromTs(s: string) {
  const file = ts.createSourceFile('idl.ts', s, ts.ScriptTarget.Latest, true);
  let result: any;
  function visit(n: ts.Node) {
    if (ts.isVariableDeclaration(n) && n.name.getText() === 'IDL' && n.initializer)
      result = literal(n.initializer);
    ts.forEachChild(n, visit);
  }
  visit(file);
  if (!result) throw new Error('IDL constant missing');
  return result;
}
async function add(
  name: string,
  url: string,
  category: 'dex' | 'bridge',
  address?: string,
  mode?: string,
  wormhole = false,
) {
  const s = await text(url),
    idl = url.endsWith('.ts') ? fromTs(s) : JSON.parse(s);
  const wh: Record<string, number> = {
    initialize: 0,
    attestToken: 1,
    completeNative: 2,
    completeWrapped: 3,
    transferWrapped: 4,
    transferNative: 5,
    registerChain: 6,
    createWrapped: 7,
    upgradeContract: 8,
    completeNativeWithPayload: 9,
    completeWrappedWithPayload: 10,
    transferWrappedWithPayload: 11,
    transferNativeWithPayload: 12,
  };
  programs.push({
    name,
    address: address ?? idl.address ?? idl.metadata?.address,
    category,
    mode,
    source: url,
    instructions: idl.instructions.map((i: any) => ({
      name: i.name,
      discriminator: wormhole ? [wh[i.name]] : (i.discriminator ?? discriminator(i.name)),
      accounts: i.accounts,
      args: i.args ?? [],
    })),
    types: idl.types ?? [],
  });
}
await add(
  'Jupiter',
  'https://raw.githubusercontent.com/jup-ag/instruction-parser/main/src/idl/jupiter.ts',
  'dex',
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
);
await add(
  'Raydium CLMM',
  'https://raw.githubusercontent.com/raydium-io/raydium-idl/master/raydium_clmm/raydium_clmm.json',
  'dex',
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
);
await add(
  'Raydium CPMM',
  'https://raw.githubusercontent.com/raydium-io/raydium-idl/master/raydium_cpmm/raydium_cp_swap.json',
  'dex',
  'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
);
await add('Orca', 'https://unpkg.com/@orca-so/whirlpools-sdk/dist/artifacts/whirlpool.json', 'dex');
await add(
  'Meteora',
  'https://raw.githubusercontent.com/MeteoraAg/dlmm-sdk/main/idls/dlmm.json',
  'dex',
);
await add(
  'Pump.fun',
  'https://raw.githubusercontent.com/pump-fun/pump-public-docs/main/idl/pump.json',
  'dex',
);
await add(
  'Pump AMM',
  'https://raw.githubusercontent.com/pump-fun/pump-public-docs/main/idl/pump_amm.json',
  'dex',
);
await add(
  'CCTP',
  'https://raw.githubusercontent.com/circlefin/solana-cctp-contracts/master/examples/target/idl/token_messenger_minter_031.json',
  'bridge',
  undefined,
  'burn–mint',
);
await add(
  'CCTP v2',
  'https://raw.githubusercontent.com/circlefin/solana-cctp-contracts/master/examples/target/idl/token_messenger_minter_v2.json',
  'bridge',
  undefined,
  'burn–mint',
);
await add(
  'Wormhole',
  'https://raw.githubusercontent.com/wormhole-foundation/wormhole/main/solana/idl/token_bridge.json',
  'bridge',
  'wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb',
  'message redemption',
  true,
);
await add(
  'deBridge DLN',
  'https://raw.githubusercontent.com/debridge-finance/abis-and-idls/master/idls/src.ts',
  'bridge',
  'src5qyZHqTqecJV4aY6Cb6zDZLMDzrDKKezs22MPHr4',
  'solver fulfillment',
);
await text('https://raw.githubusercontent.com/allbridge-io/allbridge-core-docs/master/README.md');
await add(
  'Allbridge Core',
  'https://raw.githubusercontent.com/allbridge-io/allbridge-core-js-sdk/main/src/services/models/sol/types/bridge.json',
  'bridge',
  'BrdgN2RPzEMWF96ZbnnJaUtQDQx7VRXYaHHbYCBvceWB',
  'pool settlement',
);
const mayanSource =
  'https://raw.githubusercontent.com/mayan-finance/swap-sdk/main/src/solana/solanaSwift.ts';
await text(mayanSource);
const args = [
  ['amountInMin', 'u64'],
  ['nativeInput', 'u8'],
  ['feeSubmit', 'u64'],
  ['destAddress', { array: ['u8', 32] }],
  ['destinationChain', 'u16'],
  ['tokenOut', { array: ['u8', 32] }],
  ['amountOutMin', 'u64'],
  ['gasDrop', 'u64'],
  ['feeCancel', 'u64'],
  ['feeRefund', 'u64'],
  ['deadline', 'u64'],
  ['refAddress', { array: ['u8', 32] }],
  ['feeRateRef', 'u8'],
  ['feeRateMayan', 'u8'],
  ['auctionMode', 'u8'],
  ['randomKey', { array: ['u8', 32] }],
].map(([name, type]) => ({ name, type }));
for (const [name, address] of [
  ['Mayan Swift', 'BLZRi6frs4X4DNLw56V4EXai1b6QVESN1BhHBTYM9VcY'],
  ['Mayan Swift v2', 'mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny'],
])
  programs.push({
    name,
    address,
    category: 'bridge',
    mode: 'solver fulfillment',
    source: mayanSource,
    instructions: [
      { name: 'init_order', discriminator: discriminator('init_order'), accounts: [], args },
    ],
    types: [],
  });
const tipsResponse = await fetch('https://mainnet.block-engine.jito.wtf/api/v1/getTipAccounts', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTipAccounts', params: [] }),
  signal: AbortSignal.timeout(15000),
});
const tips: any = await tipsResponse.json();
if (!Array.isArray(tips.result)) throw new Error('Jito account registry unavailable');
if (
  programs.some(
    (p) => !p.address || p.instructions.some((i) => i.discriminator.some((x) => x === undefined)),
  )
)
  throw new Error('Invalid registry');
await mkdir('data', { recursive: true });
await writeFile(
  'data/registry.json',
  JSON.stringify(
    { version: 1, updatedAt: new Date().toISOString(), programs, tips: tips.result, sources },
    null,
    2,
  ),
);
console.log(
  `Registry: ${programs.length} programs, ${tips.result.length} tip accounts. Source hashes recorded.`,
);

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalize } from '../packages/core/normalize.js';
import { decodePoolSwaps, needsPoolSwaps } from '../packages/core/pool-swaps.js';

const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const fixture = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/raydium-' + name + '.json', 'utf8'));

test('Additional venues bind their observed vault transfers and disclose empirical layouts', () => {
  const samples = JSON.parse(readFileSync('tests/fixtures/venue-additional.json', 'utf8'));
  const expected = [
    ['Byreal', 'FSLSua26xaXSLUG31SnyifgS6wgkRh5SirbCZW9zXNoG', '3.0', '3.1'],
    ['PancakeSwap CLMM', 'DJNtGuBGEQiUCWE8F981M2C3ZghZt2XLD8f2sQdZ6rsZ', '0.5', '0.6'],
    ['Meteora DLMM Pro', '5kfEHdRZJ8tJn4E6MH5CATVD7s7zVN292rxs7AnPzgyp', '0.0', '0.1'],
    ['SolFi V2', '65ZHSArs5XxPseKQbB1B4r16vDxMWnCxHMzogDAqiDUc', '0.1', '0.2'],
    ['GoonFi V2', '9yE49sMheNg9Jia9eokPiEgG7suBgD1crLJoN4tn2Y8u', '0.1', '0.2'],
    ['DefiTuna Fusion', '6zCEiNtoKzwUHfAT3bVaM1hzypuG5qF2KkPPP3tXyEN1', '1.0', '1.1'],
    ['Quantum', '8R5qdXKMn2KcfHBy9rEpi43KScHewqvRAcpFyqoL3wap', '0.1', '0.2'],
  ];
  for (const [i, [protocol, pool, input, output]] of expected.entries()) {
    const raw = samples[i],
      tx = normalize(raw, registry.programs);
    const fill = tx.actions.find((a) => a.protocol === protocol && a.poolSwap)?.poolSwap;
    assert.equal(fill?.pool, pool, protocol);
    assert.equal(tx.events.find((e) => e.id === fill?.input)?.path, input);
    assert.equal(tx.events.find((e) => e.id === fill?.output)?.path, output);
    assert.equal(!!fill?.inferred, ['SolFi V2', 'GoonFi V2', 'Quantum'].includes(protocol));
    if (protocol === 'Meteora DLMM Pro') continue;
    // Keeping account positions and balances intact cannot compensate for
    // missing proof that the market authority authorized the outbound transfer.
    const [outer, inner] = output.split('.').map(Number);
    raw.meta.innerInstructions.find((g: any) => g.index === outer).instructions[
      inner
    ].parsed.info.authority = raw.transaction.message.accountKeys[0].pubkey;
    const changed = normalize(raw, registry.programs);
    assert.ok(!changed.actions.some((a) => a.poolSwap?.pool === pool));
  }
});

test('Raydium binds the executed pool and exact transfer instructions across AMM, CPMM and CLMM', () => {
  for (const [name, pool, input, output] of [
    ['amm-v2', '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', '4.0', '4.1'],
    ['cpmm', 'J767ucWzRCeBbfs1nQgsWaMvtkCnCtoUVq94tpmVtGa7', '2.10', '2.11'],
    ['clmm', '3nMFwZXwY1s1M5s8vYAHqd4wGs4iSxXE4LRoUMMYqEgF', '0.4', '0.5'],
  ]) {
    const tx = normalize(fixture(name), registry.programs);
    assert.deepEqual(
      tx.actions.flatMap((a) => a.poolSwap ?? []),
      [
        {
          pool,
          input: tx.events.find((e) => e.path === input)!.id,
          output: tx.events.find((e) => e.path === output)!.id,
        },
        ...(name === 'clmm'
          ? [
              {
                pool: '8sjV1AqBFvFuADBCQHhotaRq5DFFYSjjg1jMyVWMqXvZ',
                input: tx.events.find((e) => e.path === '0.1')!.id,
                output: tx.events.find((e) => e.path === '0.2')!.id,
              },
            ]
          : []),
        ...(name === 'amm-v2'
          ? []
          : [
              {
                pool: '8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo',
                inferred: true,
                input: tx.events.find((e) => e.path === (name === 'cpmm' ? '3.1' : '0.8'))!.id,
                output: tx.events.find((e) => e.path === (name === 'cpmm' ? '3.2' : '0.9'))!.id,
              },
            ]),
      ],
    );
  }
});

test('A transfer in a sibling invocation cannot complete a pool swap', () => {
  const raw = fixture('clmm');
  raw.meta.innerInstructions[0].instructions[5].stackHeight = 2;
  const tx = normalize(raw, registry.programs);
  assert.deepEqual(
    tx.actions.filter((a) => a.poolSwap).map((a) => a.protocol),
    ['Manifest', 'BisonFi'],
  );
});

test('Executed pool, vault transfers and explicit fee instructions match mainnet evidence', () => {
  const cases: Record<string, string[][]> = {
    orca: [['Orca', '56QW1m7pe5TdbEg9hTqmCB943LT3PSauVyBdnX4UACXH', '0.10', '0.11']],
    meteora: [['Meteora', '8sEF9CqmRAq3hCzgKXm3H5CFFv96bw7dKcy7UVkBCgSc', '1.1', '1.2']],
    'pump-amm': [
      [
        'Pump AMM',
        'B3Hmy77LJKaCThQKoZSSV4HMPhHD4CNF6sAkQD9daChV',
        '5.2',
        '5.1',
        '5.3',
        '5.4',
        '5.5',
      ],
    ],
    'venue-damm': [
      ['Orca', 'Hxw77h9fEx598afiiZunwHaX3vYu9UskDk9EpPNZp1mG', '0.1', '0.2'],
      ['Meteora DAMM v1', '4bhZ2mmGSuucuH9pj4Txn1HYrLnikCw9wb5WV4iGnbQa', '0.6', '0.9', '0.4'],
      ['Meteora DAMM v2', '4ZPS4vhhabdrPdBMYxf3wAsJwfCbRTarwnD8k1ZnHGMX', '0.12', '0.13'],
      ['Raydium CLMM', '3nMFwZXwY1s1M5s8vYAHqd4wGs4iSxXE4LRoUMMYqEgF', '0.16', '0.17'],
    ],
    'venue-dbc': [['Meteora DBC', 'EdU9QXn6p6BN4H5BzbLsh6Hy8i5aF8M7LU8FEq6Dh5sr', '5.0', '5.1']],
    'venue-launch': [
      ['Raydium LaunchLab', 'FXBBm8BpQRBvckJCXFKjNVajfuUnhBLycb4brpkd6sNF', '5.2', '5.3'],
    ],
    'venue-legacy': [
      ['Orca Token Swap', 'M3DfDvKZ9WEWYWcBuguvt3rYSbKqj66PgjW69DoEq9C', '0.1', '0.3'],
      ['Saber StableSwap', 'KwnjUuZhTMTSGAaavkLEmSyfobY16JNH4poL9oeeEvE', '0.5', '0.6', '0.7'],
      ['PancakeSwap CLMM', 'DJNtGuBGEQiUCWE8F981M2C3ZghZt2XLD8f2sQdZ6rsZ', '0.9', '0.10'],
    ],
    'venue-curve': [
      ['BisonFi', '8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo', '0.12', '0.13'],
      ['Pump.fun', 'DTDYqQMFLrYfwg7EpqYEpa4CmDmTWr2pmqU3NQfLt5p1', '0.21', '0.20', '0.22'],
    ],
  };
  for (const [name, expected] of Object.entries(cases)) {
    const raw = JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8'));
    const tx = normalize(raw, registry.programs);
    const fills = () =>
      tx.actions
        .filter((a) => a.poolSwap)
        .sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }))
        .map((a) => {
          const { pool, input, output, fees = [] } = a.poolSwap!;
          return [
            a.protocol,
            pool,
            ...[input, output, ...fees].map((id) => tx.events.find((e) => e.id === id)!.path),
          ];
        });
    assert.deepEqual(fills(), expected, name);
    const before = structuredClone(tx.events);
    tx.poolDecoderVersion = 1;
    for (const a of tx.actions) delete a.poolSwap;
    assert.ok(needsPoolSwaps(tx));
    decodePoolSwaps(tx, raw);
    assert.deepEqual(fills(), expected);
    assert.equal(needsPoolSwaps(tx), false);
    assert.deepEqual(tx.events, before);
  }
});

test('A mismatched pool mint or unproven BisonFi vault authority suppresses the fill', () => {
  const raw = fixture('clmm');
  raw.meta.innerInstructions[0].instructions[3].accounts[11] =
    raw.meta.innerInstructions[0].instructions[3].accounts[12];
  const vault = raw.meta.innerInstructions[0].instructions[7].accounts[2];
  const index = raw.transaction.message.accountKeys.findIndex((a: any) => a.pubkey === vault);
  for (const b of [...raw.meta.preTokenBalances, ...raw.meta.postTokenBalances]) {
    if (b.accountIndex === index) delete b.owner;
  }
  const tx = normalize(raw, registry.programs);
  // The independent Manifest execution remains intact.
  assert.deepEqual(
    tx.actions.filter((a) => a.poolSwap).map((a) => [a.protocol, a.path]),
    [['Manifest', '0.0']],
  );
});

test('Older AMM snapshots recover the venue once without changing accounting events', () => {
  const raw = fixture('amm-v2');
  const tx = normalize(raw, registry.programs);
  const expected = tx.actions.find((a) => a.poolSwap)!.poolSwap;
  delete tx.poolDecoderVersion;
  tx.actions = [];
  for (const event of tx.events) delete event.actionId;
  const before = structuredClone(tx.events);
  decodePoolSwaps(tx, raw);
  decodePoolSwaps(tx, raw);
  assert.deepEqual(
    tx.actions.map((a) => a.poolSwap),
    [expected],
  );
  assert.deepEqual(tx.events, before);
});

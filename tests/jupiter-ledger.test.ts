import assert from 'node:assert/strict';
import test from 'node:test';
import bs58 from 'bs58';
import { auditLedger } from '../scripts/jupiter-ledger.js';
import type { Event } from '../packages/core/types.js';

const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const native = 'So11111111111111111111111111111111111111112';
const move = (
  id: string,
  kind: Event['kind'],
  source: string,
  target: string,
  mint: string,
  amount: string,
) => ({ id, signature: 'sig', kind, source, target, asset: { mint }, amount }) as Event;
const balance = (accountIndex: number, mint: string, amount: string) => ({
  accountIndex,
  mint,
  uiTokenAmount: { amount },
});

// Deliberately construct the journal by hand. A decoder defect must not
// supply both the expected amounts and the events being checked.
function example(): { raw: any; events: Event[] } {
  const raw = {
    transaction: {
      signatures: ['sig'],
      message: {
        accountKeys: ['payer', 'buffer', 'payee', 'untouched', native, token].map((pubkey) => ({
          pubkey,
        })),
        instructions: [{ programId: 'router' }],
      },
    },
    meta: {
      err: null,
      preBalances: ['9007199254742001', 0, 100, 0, 1, 1],
      postBalances: ['9007199254741896', 0, 200, 0, 1, 1],
      preTokenBalances: [balance(2, native, '80'), balance(3, 'mint', '10')],
      postTokenBalances: [balance(2, native, '120'), balance(3, 'mint', '10')],
      innerInstructions: [
        {
          index: 0,
          instructions: [
            {
              programId: token,
              parsed: { type: 'initializeAccount3', info: { account: 'buffer', mint: native } },
            },
            { programId: token, parsed: { type: 'closeAccount', info: { account: 'buffer' } } },
          ],
        },
      ],
    },
  };
  const events = [
    move('fee', 'fee', 'payer', 'system', 'SOL', '5'),
    move('fund', 'transfer', 'payer', 'buffer', 'SOL', '100'),
    move('wrap', 'wrap', 'buffer', 'buffer', native, '100'),
    move('send', 'transfer', 'buffer', 'payee', native, '40'),
    move('self', 'transfer', 'buffer', 'buffer', native, '22'),
    move('unwrap', 'unwrap', 'buffer', 'payee', native, '60'),
  ];
  return { raw, events };
}

test('Independent ledger checks SOL backing, temporary WSOL and untouched RPC rows in atomic units', () => {
  const { raw, events } = example();
  assert.deepEqual(auditLedger(raw, events), { pairs: 8, temporaryPairs: 1, differences: [] });
  events[3].amount = '39';
  raw.meta.postTokenBalances[1].uiTokenAmount.amount = '8';
  assert.deepEqual(Object.fromEntries(auditLedger(raw, events).differences), {
    'buffer/SOL': '-1',
    'payee/SOL': '1',
    ['buffer/' + native]: '-1',
    ['payee/' + native]: '1',
    'untouched/mint': '-2',
  });
});

test('Compiled lookup keys and ordered SPL batch operations yield the same temporary witness', () => {
  const { raw, events } = example(),
    msg = raw.transaction.message,
    group = raw.meta.innerInstructions[0];
  const parsed = group.instructions.map((ix: any) => ix.parsed);
  group.instructions = [
    { programId: token, parsed: { type: 'batch', info: { instructions: parsed } } },
  ];
  assert.equal(auditLedger(raw, events).temporaryPairs, 1);
  parsed.reverse();
  assert.equal(auditLedger(raw, events).temporaryPairs, 0);
  msg.accountKeys = ['payer', 'buffer'];
  raw.meta.loadedAddresses = { writable: ['payee', 'untouched'], readonly: [native, token] };
  msg.instructions = [{ programIdIndex: 5, accounts: [1, 4, 0], data: bs58.encode([1]) }];
  group.instructions = [{ programIdIndex: 5, accounts: [1, 2, 0], data: bs58.encode([9]) }];
  assert.deepEqual(auditLedger(raw, events), { pairs: 8, temporaryPairs: 1, differences: [] });
  raw.meta.err = { InstructionError: [0, 'failed'] };
  assert.equal(auditLedger(raw, events).temporaryPairs, 0);
});

test('Unsafe, duplicate, out-of-range or missing evidence cannot pass as balanced', () => {
  const { raw, events } = example();
  assert.throws(() => auditLedger(raw, [...events, events[0]]), /duplicate journal/);
  assert.throws(
    () => auditLedger(raw, [{ ...events[0], signature: 'other' }]),
    /another transaction/,
  );
  for (const amount of ['1.0', '-1', '18446744073709551616', '0x05', ''])
    assert.throws(() => auditLedger(raw, [{ ...events[0], amount }]));
  for (const change of [
    (r: any) => (r.meta.preBalances[0] = Number.MAX_SAFE_INTEGER + 1),
    (r: any) => r.meta.postBalances.pop(),
    (r: any) => r.meta.preTokenBalances.push(r.meta.preTokenBalances[0]),
    (r: any) => (r.meta.postTokenBalances[0].accountIndex = 42),
    (r: any) => delete r.meta.postTokenBalances,
  ]) {
    const copy = structuredClone(raw);
    change(copy);
    assert.throws(() => auditLedger(copy, events));
  }
});

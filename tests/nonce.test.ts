import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { checkNonce } from '../apps/api/nonce-check.js';
import { nonceOperations } from '../packages/core/nonce.js';
import { normalize } from '../packages/core/normalize.js';
import { SYSTEM, TOKEN } from '../packages/core/types.js';

const read = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/nonce-' + name + '.json', 'utf8'));
const { init, withdraw, failed } = read('operations');

test('real nonce withdrawals are individual SOL transfers and leave no balance residual', () => {
  const tx = normalize(withdraw, []);
  assert.equal(tx.nonce?.length, 16);
  assert.equal(tx.events.length, 17);
  const payments = tx.events.filter((e) => e.kind === 'transfer');
  assert.equal(payments.length, 16);
  for (const op of tx.nonce!) {
    assert.ok(op.kind === 'withdraw' && op.status === 'applied');
    const movement = payments.find((e) => e.path === op.path)!;
    assert.equal(movement.source, op.account);
    assert.equal(movement.target, op.destination);
    assert.equal(movement.amount, op.lamports);
    assert.notEqual(movement.source, op.authority);
  }
  const reverted = structuredClone(withdraw);
  reverted.meta.err = { InstructionError: [1, 'InvalidArgument'] };
  const aborted = normalize(reverted, []);
  assert.equal(aborted.nonce?.[0].status, 'failed-transaction');
  assert.deepEqual(
    aborted.events.map((e) => e.kind),
    ['fee'],
  );
});

test('real initialization and failed advance retain instruction evidence without inventing payments', () => {
  const created = normalize(init, []);
  assert.equal(created.nonce?.[0].kind, 'initialize');
  assert.equal(created.nonce?.[0].path, '1');
  assert.ok(!created.events.some((e) => e.path === '1'));
  const aborted = normalize(failed, []);
  const op = aborted.nonce?.[0];
  assert.ok(op?.kind === 'advance');
  assert.equal(op.usage, 'candidate');
  assert.equal(op.status, 'failed-transaction');
  assert.deepEqual(
    aborted.events.map((e) => e.kind),
    ['fee'],
  );
});

test('only the leading System advance is a candidate; compiled instructions preserve roles and u64 precision', () => {
  const message = failed.transaction.message;
  const keys = message.accountKeys.map((a: any) => a.pubkey);
  const ix = message.instructions[0];
  const { nonceAccount, nonceAuthority, recentBlockhashesSysvar } = ix.parsed.info;
  const indices = [nonceAccount, recentBlockhashesSysvar, nonceAuthority].map((a) =>
    keys.indexOf(a),
  );
  const compiled = (tag: number, accounts: number[], body: Uint8Array = new Uint8Array()) => ({
    programIdIndex: keys.indexOf(SYSTEM),
    accounts,
    data: bs58.encode(Uint8Array.from([tag, 0, 0, 0, ...body])),
  });
  const [first, later, inner, auth, upgrade, withdrawal, ...rest] = nonceOperations(failed, keys, [
    { path: '0', ix: compiled(4, indices) },
    { path: '1', ix },
    { path: '2.0', ix },
    { path: '3', ix: compiled(7, [indices[0], indices[2]], bs58.decode(TOKEN)) },
    { path: '4', ix: compiled(12, [indices[0]]) },
    { path: '5', ix: compiled(5, [indices[0], 0, 1, 2, indices[2]], new Uint8Array(8).fill(255)) },
    { path: '6', ix: { ...ix, programId: TOKEN } },
    { path: '7', ix: compiled(5, indices) },
  ]);
  assert.ok(first.kind === 'advance' && first.usage === 'candidate');
  assert.ok(later.kind === 'advance' && later.usage === 'ordinary');
  assert.ok(inner.kind === 'advance' && inner.usage === 'ordinary');
  assert.ok(
    auth.kind === 'authorize' && auth.authority === nonceAuthority && auth.newAuthority === TOKEN,
  );
  assert.equal(upgrade.kind, 'upgrade');
  assert.ok(withdrawal.kind === 'withdraw' && withdrawal.lamports === '18446744073709551615');
  assert.deepEqual(rest, []);
});

// Recorded finalized responses include the actual parent blockhash and both
// signed transactions. Check the RPC cursor and scope as well as the result.
async function replay(calls: any[]) {
  const signature = calls[0][1][0];
  let i = 0;
  return checkNonce(signature, async (method, params) => {
    const [expectedMethod, expectedParams, response] = calls[i++];
    assert.equal(method, expectedMethod);
    assert.deepEqual(params, expectedParams);
    return response;
  });
}

test('historical nonce derivation matches a real signed hash; recent and ambiguous evidence stay distinct', async () => {
  const calls = read('history');
  const match = await replay(calls);
  assert.ok(match?.result === 'derived');
  assert.equal(match.previousSlot, 477058737);
  assert.equal(match.blockhash, '7ZbDn7g4iuFxCPdDegnrEwcH1fpmqCJHFTkn181E1f6z');
  const recent = structuredClone(calls);
  recent[0][2].transaction.message.recentBlockhash = recent[1][2].previousBlockhash;
  assert.equal((await replay(recent.slice(0, 2)))?.result, 'recent');
  const ambiguous = structuredClone(calls);
  ambiguous[2][2][0].slot = calls[0][2].slot;
  assert.equal((await replay(ambiguous))?.result, 'unknown');
  const wrongHash = structuredClone(calls);
  wrongHash[4][2].previousBlockhash = calls[1][2].previousBlockhash;
  assert.equal((await replay(wrongHash))?.result, 'unknown');
  const unrelated = structuredClone(calls);
  unrelated[3][2].transaction.message.instructions[0].programId = TOKEN;
  assert.equal((await replay(unrelated))?.result, 'unknown');
});

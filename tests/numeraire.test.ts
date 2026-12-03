import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize } from '../packages/core/normalize.js';
import { marketRoutes, jupiterComparison } from '../packages/core/market-route.js';
import { NUMERAIRE } from '../packages/core/numeraire.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);
const mixed = read('tests/fixtures/numeraire-mixed.json');
const reverse = read('tests/fixtures/numeraire-reverse.json');
const find = (raw: any) => decode(raw).actions.find((a) => a.program === NUMERAIRE && a.poolSwap);

test('Perena Numeraire binds both vaults, including Token-2022 input and payout before debit', () => {
  for (const [raw, paid, received] of [
    [mixed, '1208636', '1208853'],
    [reverse, '10020', '10009'],
  ]) {
    const tx = decode(raw),
      leg = marketRoutes(tx)
        .flatMap((r) => r.legs)
        .find((l) => l.action.program === NUMERAIRE)!;
    assert.equal(leg.action.instruction, 'swap_exact_in');
    assert.ok(!leg.action.poolSwap.inferred);
    assert.equal(leg.input.amount, paid);
    assert.equal(leg.output.amount, received);
    assert.equal(leg.input.targetOwner, leg.action.poolSwap.pool);
    assert.equal(leg.output.sourceOwner, leg.action.poolSwap.pool);
    assert.equal(jupiterComparison(tx, leg), 'exact');
  }
});

function sample() {
  const raw = structuredClone(mixed),
    logs: string[] = raw.meta.logMessages;
  const call = raw.meta.innerInstructions
    .flatMap((g: any) => g.instructions)
    .find((ix: any) => ix.programId === NUMERAIRE);
  const i = logs.findIndex((l) => l.startsWith('Program data: k4jVC5YXjZ'));
  const event = Buffer.from(logs[i].slice(14), 'base64');
  const bytes = Buffer.from(bs58.decode(call.data));
  return { raw, call, logs, i, event, bytes };
}

test('Numeraire refuses contradictory events, wrong mints, quote calls and incomplete logs', () => {
  for (const offset of [0, 8, 16, 24, 32, 64, 65, 66]) {
    const { raw, event, logs, i } = sample();
    event[offset] ^= 1;
    logs[i] = 'Program data: ' + event.toString('base64');
    assert.equal(find(raw), undefined);
  }
  for (const index of [0, 1, 2, 5, 6, 8, 10]) {
    const { raw, call } = sample();
    call.accounts[index] = call.accounts[7];
    assert.equal(find(raw), undefined);
  }
  const { raw, call, bytes } = sample();
  bytes.writeBigUInt64BE(0x44d1b1aab9641dbfn);
  call.data = bs58.encode(bytes);
  assert.equal(find(raw), undefined);
  const truncated = sample();
  truncated.logs.splice(truncated.i + 1, Infinity, 'Log truncated');
  assert.equal(find(truncated.raw), undefined);
});

test('Synthetic Numeraire IDL variants enforce exact-out limits and fixed hinted lengths', () => {
  for (const [tag, out, hinted] of [
    [0x62eff4e910ec2831n, false, true],
    [0xfa49652126cf4bb8n, true, false],
    [0x99d0ce463eea62b6n, true, true],
  ] as const) {
    const { raw, call, logs, i, event, bytes } = sample();
    bytes.writeBigUInt64BE(tag);
    if (out) {
      bytes.writeBigUInt64LE(event.readBigUInt64LE(16), 10);
      event.writeBigUInt64BE(0x47427f7be71de35cn);
    }
    const bound = out ? event.readBigUInt64LE(8) : event.readBigUInt64LE(16);
    const update = (n: bigint) => {
      bytes.writeBigUInt64LE(n, 18);
      event.writeBigUInt64LE(n, 24);
      logs[i] = 'Program data: ' + event.toString('base64');
      call.data = bs58.encode(hinted ? Buffer.concat([bytes, Buffer.alloc(90)]) : bytes);
    };
    update(bound);
    assert.equal(
      find(raw)?.instruction,
      'swap_exact_' + (out ? 'out' : 'in') + (hinted ? '_hinted' : ''),
    );
    call.data = bs58.encode(bs58.decode(call.data).slice(0, -1));
    assert.equal(find(raw), undefined);
    update(bound + (out ? -1n : 1n));
    assert.equal(find(raw), undefined);
  }
});

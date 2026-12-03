import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';
import { jupiterComparison, marketRoutes } from '../packages/core/market-route.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const [binary, reverse, bonk, self, denali] = read('tests/fixtures/venue-execution-evidence.json');
const registry = read('data/registry.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);
const calls = (raw: any): any[] => raw.meta.innerInstructions.flatMap((g: any) => g.instructions);
const find = (raw: any, name: string) =>
  decode(raw).actions.find((a) => a.protocol === name && a.poolSwap);

test('BinaryFi V4 uses the observed transfer pair and its own return in both directions', () => {
  for (const raw of [binary, reverse]) {
    const tx = decode(raw),
      route = marketRoutes(tx)[0];
    const leg = route.legs.find((l) => l.action.protocol === 'BinaryFi')!;
    assert.equal(leg.action.poolSwap.inferred, true);
    assert.equal(leg.action.poolSwap.jupiterEvent?.variant, 'BinaryFiV4');
    assert.ok(route.legs.every((l) => jupiterComparison(tx, l) === 'exact'));
    const saved = structuredClone(tx);
    saved.actions = saved.actions.filter((a) => a.id !== leg.action.id);
    saved.poolDecoderVersion = 0;
    upgradePoolSwaps(saved, raw, registry);
    assert.deepEqual(marketRoutes(saved), [route]);
  }
});

test('An opaque tag is checked against the same invocation, never used to select direction', () => {
  for (const change of [
    'new echoed tag',
    'tag',
    'direction',
    'input',
    'output',
    'duplicate',
    'foreign frame',
    'malformed',
    'truncated',
  ]) {
    const raw = structuredClone(binary),
      ix = calls(raw).find((x) => x.programId.startsWith('B72M'));
    const logs: string[] = raw.meta.logMessages,
      prefix = 'Program return: ' + ix.programId + ' ';
    const i = logs.findIndex((l) => l.startsWith(prefix));
    const record = Buffer.from(logs[i].slice(prefix.length), 'base64');
    if (change === 'new echoed tag' || change === 'tag') {
      const b = bs58.decode(ix.data);
      b[17] = 19;
      ix.data = bs58.encode(b);
      if (change === 'new echoed tag') record[116] = 19;
    }
    if (change === 'direction') record[1] ^= 1;
    if (change === 'input') record[2] ^= 1;
    if (change === 'output') record[10] ^= 1;
    logs[i] = prefix + record.toString('base64');
    if (change === 'duplicate') logs.splice(i, 0, logs[i]);
    if (change === 'foreign frame') logs.push(...logs.splice(i, 1));
    if (change === 'malformed') logs[i] = prefix + '?';
    if (change === 'truncated') logs.splice(i + 1);
    assert.equal(!!find(raw, 'BinaryFi'), change === 'new echoed tag', change);
  }
});

test('A nonzero Denali field needs an independent exact settlement event', () => {
  const action = find(denali, 'Denali')!;
  assert.ok(action.poolSwap?.inferred);
  assert.equal(action.args.opaque_value, '53588974');
  for (const offset of [0, 8, 16, 48, 80, 81, 89, 97]) {
    const raw = structuredClone(denali);
    const event = calls(raw).find((x) => x.programId === action.program && x.accounts.length === 1);
    const bytes = bs58.decode(event.data);
    bytes[offset] ^= 1;
    event.data = bs58.encode(bytes);
    assert.equal(find(raw, 'Denali'), undefined, String(offset));
  }
});

test('A zero BonkSwap referral to the trader remains separate from the unique payout', () => {
  const tx = decode(bonk),
    leg = marketRoutes(tx)[0].legs.find((l) => l.action.protocol === 'BonkSwap')!;
  const fee = tx.events.find((e) => leg.action.poolSwap.fees?.includes(e.id))!;
  assert.equal(fee.target, leg.output.target);
  assert.equal(fee.amount, '0');
  assert.equal(leg.output.amount, '128025110');
  assert.equal(jupiterComparison(tx, leg), 'exact');
  const raw = structuredClone(bonk);
  raw.meta.innerInstructions[0].instructions[7].parsed.info.amount = '1';
  assert.equal(find(raw, 'BonkSwap'), undefined);
});

test('Manifest self-match explains a payout with no debit and never invents a causal swap', () => {
  const tx = decode(self),
    warning = (w: string) => w.startsWith('Manifest self-match at ');
  assert.equal(tx.warnings.filter(warning).length, 1);
  assert.ok(!find(self, 'Manifest'));
  upgradePoolSwaps(tx, self, registry);
  assert.equal(tx.warnings.filter(warning).length, 1);
  const raw = structuredClone(self),
    logs: string[] = raw.meta.logMessages;
  const i = logs.findIndex((l) => l.startsWith('Program data: OubyA0tx'));
  const record = Buffer.from(logs[i].slice(14), 'base64');
  record[40] ^= 1; // The maker is a different account.
  logs[i] = 'Program data: ' + record.toString('base64');
  assert.ok(!decode(raw).warnings.some(warning));
  upgradePoolSwaps(tx, raw, registry);
  assert.ok(!tx.warnings.some(warning));
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const registry = read('data/registry.json');
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);
const perps = read('tests/fixtures/perps-close.json');
const vault = read('tests/fixtures/denali-vault.json')[1];
const sponsored = read('tests/fixtures/sponsored-vault.json');
test('A new Perps request at the same address does not erase the earlier return', () => {
  const tx = decode(read('tests/fixtures/perps-reopen.json'));
  const refund = tx.events.find((e) => e.warning?.includes('Jupiter Perps'))!;
  assert.equal(refund.amount, '2235200');
  assert.ok(
    tx.events.some(
      (e) => e.kind === 'rent' && e.target === refund.source && e.ordinal > refund.ordinal,
    ),
  );
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
});
const inferred = (raw: any) => decode(raw).events.filter((e) => e.warning?.startsWith('Inferred '));

test('Perps separates the token account close from the request balance returned to its owner', () => {
  const tx = decode(perps),
    [refund] = inferred(perps);
  const a = perps.transaction.message.instructions[6].accounts;
  assert.deepEqual([refund.source, refund.target, refund.amount], [a[4], a[1], '2235200']);
  assert.equal(tx.events.find((e) => e.source === a[5] && e.kind === 'close')?.amount, '1488440');
  assert.match(refund.warning!, /confirmed the request closure/);
  // Changing the actual reserve with a matching credit must change the
  // result even though the amount embedded in the position event is fixed.
  const raw = structuredClone(perps);
  const index = (key: string) =>
    raw.transaction.message.accountKeys.findIndex((k: any) => k.pubkey === key);
  raw.meta.preBalances[index(a[4])] += 100;
  raw.meta.postBalances[index(a[1])] += 100;
  assert.equal(inferred(raw)[0].amount, '2235300');
  raw.meta.postBalances[index(a[1])]--;
  assert.equal(inferred(raw).length, 0);
});

test('A foreign event, wrong owner, trailing payload or unrelated CPI cannot establish a Perps refund', () => {
  for (const change of ['program', 'owner', 'trailing', 'depth', 'authority', 'destination']) {
    const raw = structuredClone(perps);
    const [event, close] = raw.meta.innerInstructions.at(-1).instructions;
    const bytes = bs58.decode(event.data);
    if (change === 'program') event.programId = close.programId;
    if (change === 'owner') {
      bytes[53] ^= 1;
      event.data = bs58.encode(bytes);
    }
    if (change === 'trailing') event.data = bs58.encode(Uint8Array.from([...bytes, 0]));
    if (change === 'depth') event.stackHeight++;
    if (change === 'authority') event.accounts[0] = close.programId;
    if (change === 'destination')
      close.parsed.info.destination = raw.transaction.message.accountKeys[0].pubkey;
    assert.equal(inferred(raw).length, 0, change);
    assert.ok(
      decode(raw).warnings.some((w) => w.startsWith('Unexplained SOL')),
      change,
    );
  }
});

test('BuyLst separates principal, buffer reserve and an optional manager credit even with a different payer', () => {
  const [refund] = inferred(vault);
  assert.equal(refund.amount, '1488440');
  const tx = decode(sponsored),
    [reserve, fee] = inferred(sponsored);
  const funding = tx.events.find((e) => e.path === '2.12')!;
  assert.notEqual(reserve.target, funding.source);
  assert.equal(reserve.amount, funding.amount);
  assert.match(reserve.warning!, /different payer/);
  assert.deepEqual([fee.kind, fee.amount, fee.source], ['fee', '290', reserve.source]);
  assert.match(fee.warning!, /manager fee/);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  const changed = structuredClone(sponsored);
  const keys = changed.transaction.message.accountKeys;
  changed.meta.postBalances[keys.findIndex((k: any) => k.pubkey === fee.target)]++;
  assert.equal(inferred(changed).length, 0);
});

test('Refunds require matching raw evidence and survive repeated upgrades exactly once', () => {
  for (const raw of [perps, vault, sponsored]) {
    const fresh = decode(raw),
      saved = structuredClone(fresh);
    saved.events = saved.events.filter((e) => !e.warning?.startsWith('Inferred '));
    saved.warnings = saved.warnings.filter((w) => !w.startsWith('Inferred '));
    for (let pass = 0; pass < 2; pass++) {
      upgradePoolSwaps(saved, raw, registry);
      assert.deepEqual(saved.events, fresh.events);
      assert.deepEqual(saved.warnings, fresh.warnings);
    }
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alignNativeOrigin } from '../packages/core/native-settlement.js';
import test from 'node:test';
import { normalize, upgradePoolSwaps } from '../packages/core/normalize.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const registry = read('data/registry.json');
const decode = (raw: unknown) => normalize(raw, registry.programs, registry.tips);
const [reopen, yolo] = read('tests/fixtures/native-adjustments.json');
const curve = read('tests/fixtures/jupiter-settlement.json')[4];

test('Two closes of the same PumpSwap volume account refund each lifetime separately', () => {
  const tx = decode(reopen);
  const closes = tx.events.filter((e) => e.kind === 'close' && e.program.startsWith('pAMM'));
  assert.deepEqual(
    closes.map((e) => [e.path, e.amount]),
    [
      ['4.9', '1346200'],
      ['4.17', '1346200'],
    ],
  );
  assert.equal(closes[0].source, closes[1].source);
  assert.equal(closes[0].target, tx.actions.find((a) => a.path === '4.9')!.accounts.user);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  const missing = structuredClone(reopen);
  missing.meta.innerInstructions.find((g: any) => g.index === 4).instructions[18].data = '1';
  const gap = decode(missing);
  assert.ok(!gap.events.some((e) => e.kind === 'close' && e.path === '4.17'));
  assert.ok(gap.warnings.some((w) => w.startsWith('Unexplained SOL')));
});

test('Pump curve buyback comes from the curve, and a rent refund goes to the user even when funded by someone else', () => {
  const tx = decode(curve);
  const buy = tx.actions.find((a) => a.path === '3.13')!;
  const fee = tx.events.find((e) => e.kind === 'fee' && e.path === '3.18')!;
  assert.deepEqual(
    [fee.source, fee.target, fee.amount],
    [buy.accounts.bonding_curve, buy.accounts.buyback_fee_recipient, '669831'],
  );
  const close = tx.events.find((e) => e.kind === 'close' && e.path === '3.19')!;
  assert.equal(close.target, buy.accounts.user);
  assert.notEqual(close.target, tx.events.find((e) => e.path === '3.11')!.source);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  const ids = tx.events.map((e) => e.id);
  tx.events = tx.events.filter((e) => e !== close && e !== fee);
  tx.poolDecoderVersion = 5;
  upgradePoolSwaps(tx, curve);
  upgradePoolSwaps(tx, curve);
  assert.deepEqual(
    tx.events.map((e) => e.id),
    ids,
  );
});

test('Stake withdrawal uses the parsed recipient and lamports before the SOL is wrapped', () => {
  const tx = decode(read('tests/fixtures/sanctum-withdraw.json'));
  const withdrawal = tx.events.find((e) => e.path === '2.14' && e.kind === 'transfer')!;
  const wrap = tx.events.find((e) => e.path === '2.15' && e.kind === 'wrap')!;
  assert.equal(withdrawal.target, wrap.source);
  assert.equal(withdrawal.amount, '1328749');
  assert.ok(withdrawal.ordinal < wrap.ordinal);
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
});

test('YOLO temporary funding is visibly inferred and requires a matching execution and signer credit', () => {
  const tx = decode(yolo),
    refund = tx.events.find((e) => e.kind === 'close' && e.path === '3')!;
  assert.equal(refund.amount, '899160');
  assert.match(refund.warning!, /^Inferred rent refund/);
  assert.ok(tx.warnings.includes(refund.warning!));
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained SOL')));
  for (const mismatch of ['event', 'credit', 'account']) {
    const raw = structuredClone(yolo);
    if (mismatch === 'event') raw.meta.innerInstructions.at(-1).instructions.at(-1).data = '1';
    if (mismatch === 'credit') raw.meta.postBalances[0]++;
    if (mismatch === 'account') raw.transaction.message.instructions[3].accounts[9] = refund.target;
    const partial = decode(raw);
    assert.ok(!partial.events.some((e) => e.id === refund.id));
    assert.ok(partial.warnings.some((w) => w.startsWith('Unexplained SOL')));
  }
});

test('A direct buyback payment supersedes the synthetic fee only with two balanced accounts. Saved notes survive and an invalid origin is cleared', () => {
  const raw = read('tests/fixtures/pump-direct-buyback.json');
  const tx = decode(raw),
    buy = tx.actions.find((a) => a.path === '7')!,
    actual = tx.events.find((e) => e.path === '7.5')!;
  const id = tx.signature + ':7.6:native-fee';
  assert.equal(actual.amount, '186515');
  assert.ok(!tx.events.some((e) => e.id === id));
  assert.ok(!tx.warnings.some((w) => w.startsWith('Unexplained')));
  const saved = structuredClone(tx);
  saved.events.push({
    ...actual,
    id,
    kind: 'fee',
    path: '7.6',
    source: buy.accounts.bonding_curve,
    program: buy.program,
    actionId: buy.id,
  });
  saved.actions.find((a) => a.id === buy.id)!.eventIds.push(id);
  saved.poolDecoderVersion = 10;
  upgradePoolSwaps(saved, raw, registry);
  assert.equal(saved.replacedFees?.[id], actual.id);
  assert.deepEqual(
    saved.events.map((e) => e.id),
    tx.events.map((e) => e.id),
  );
  const s = {
    rootEventId: id,
    rootAmount: actual.amount,
    comments: [{ id: 'note', eventId: id, text: 'Review payer', createdAt: 'today' }],
  };
  alignNativeOrigin(s, [saved]);
  assert.equal(s.rootEventId, null);
  assert.equal(s.comments[0].eventId, actual.id);
  assert.equal(s.comments[0].text, 'Review payer');
  const copy = structuredClone(raw);
  const keys = copy.transaction.message.accountKeys;
  for (const [address, delta] of [
    [buy.accounts.bonding_curve, -186515n],
    [actual.target, 186515n],
  ] as const) {
    const i = keys.findIndex((k: any) => k.pubkey === address);
    copy.meta.postBalances[i] = String(BigInt(copy.meta.postBalances[i]) + delta);
  }
  assert.equal(decode(copy).events.find((e) => e.id === id)?.amount, actual.amount);
});

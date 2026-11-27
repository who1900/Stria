import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize } from '../packages/core/normalize.js';
import { mapSignals } from '../packages/core/map-signals.js';
import { decodeMovementEvidence } from '../packages/core/movement-evidence.js';
import type { Snapshot, NormalizedTransaction } from '../packages/core/types.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8'));
const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
function capture(name: string) {
  return normalize(
    fixture(name),
    registry.programs,
    registry.tips,
    'RPC',
    name === 'debridge-dln' ? fixture('debridge-dln-parsed') : undefined,
  );
}
function at(tx: NormalizedTransaction, labels: Snapshot['labels'] = []) {
  const signals = mapSignals({ transactions: [tx], labels } as Snapshot);
  return (path: string) =>
    tx.events.filter((e) => e.path === path).flatMap((e) => signals.get(e.id) ?? []);
}

test('Mainnet Kamino repayment and collateral withdrawal bind to principal accounts inside the CPI', () => {
  const tx = capture('kamino-collateral');
  const signals = at(tx);
  assert.deepEqual(
    signals('1.5').map((s) => s.role),
    ['lending-repay'],
  );
  assert.deepEqual(
    signals('1.10').map((s) => s.role),
    ['collateral-withdraw'],
  );
  assert.equal(tx.events.find((e) => e.path === '1.10')?.amount, '225018803');
  assert.equal(tx.events.find((e) => e.path === '1.5')?.amount, '221709');
  // Identical amounts outside the Kamino invocation. The RPC parser calls these
  // ordinary transfers multisig because an extra copy of the authority was passed.
  for (const path of ['1.3', '1.9', '1.12', 'fee']) assert.deepEqual(signals(path), []);
  const raw = fixture('kamino-collateral');
  raw.meta.innerInstructions[0].instructions[10].stackHeight = null;
  assert.deepEqual(at(normalize(raw, registry.programs, registry.tips))('1.10'), []);
});

test('Mainnet collateral and staking deposits bind to individual movements, including a ten-lamport stake deposit', () => {
  for (const [name, role, path, amount] of [
    ['kamino-deposit', 'collateral-deposit', '6.2', '8349999'],
    ['stake-pool-deposit', 'staking-deposit', '1.6', '10'],
  ]) {
    const tx = capture(name);
    const signals = at(tx);
    assert.deepEqual(
      tx.events
        .filter((e) => signals(e.path).some((s) => s.role === role))
        .map((e) => [e.path, e.amount]),
      [[path, amount]],
      name,
    );
  }
});

test('Squads execution identifies the direct signed transfer and leaves member and recipient unclassified', () => {
  const tx = capture('squads-execute');
  const [signal] = at(tx)('2.0');
  assert.equal(signal.role, 'multisig-execution');
  assert.equal(signal.address, '21XFH73PsAiaB5rtbmnWVrWw4As34XEwkKZPZ7tAP1HZ');
  assert.deepEqual(at(tx)('2.1'), []);
  // Hydrating a pre-decoder saved map does not alter any movement ID or amount.
  const old = structuredClone(tx);
  delete old.movementDecoderVersion;
  for (const e of old.events) delete e.movementEvidence;
  decodeMovementEvidence(old, fixture('squads-execute'));
  assert.deepEqual(old, tx);
  decodeMovementEvidence(old, fixture('squads-execute'));
  assert.deepEqual(old, tx);
  const edited = fixture('squads-execute');
  edited.transaction.message.instructions[2].data = edited.transaction.message.instructions[3].data;
  assert.deepEqual(at(normalize(edited, registry.programs))('2.0'), []);
});

test('Real bridge principal excludes rents, protocol fees, and unrelated swap legs', () => {
  for (const [name, path, amount] of [
    ['cctp', '5.0', '52750000'],
    ['cctp-v2', '0.0', '23073023'],
    ['wormhole', '3.0', '171384004636896'],
    ['debridge-dln', '4.6', '36061827'],
    ['allbridge-core', '6.2', '24948422'],
  ]) {
    const tx = capture(name);
    const signals = at(tx);
    assert.deepEqual(
      tx.events
        .filter((e) => signals(e.path).some((s) => s.kind === 'bridge'))
        .map((e) => [e.path, e.amount]),
      [[path, amount]],
      name,
    );
  }
  const ray = at(capture('raydium-clmm'));
  assert.equal(ray('0.4')[0].role, 'swap-input');
  assert.equal(ray('0.5')[0].role, 'swap-output');
});

test('Only the exact incident, reported or exchange endpoint is identified, also for wallet-owned token accounts', () => {
  const tx = capture('web3-incident-dust');
  const signal = at(tx)('10').find((s) => s.kind === 'risk');
  assert.equal(signal?.address, 'FnvLGtucz4E1ppJHRTev6Qv4X7g8Pw6WPStHCcbAKbfx');
  assert.equal(signal?.role, 'risk-target-incident');
  const transfer = tx.events.find((e) => e.path === '10')!;
  const exchange = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  // Synthetic endpoint variations of the same on-chain movement.
  const s = {
    transactions: [
      {
        ...tx,
        events: [
          { ...transfer, sourceOwner: exchange, target: 'token-account', targetOwner: 'recipient' },
        ],
      },
    ],
    labels: [],
    addressWarnings: {
      recipient: [{ status: 'reported', title: 'Report', publisher: 'Reporter', source: 'record' }],
    },
  } as unknown as Snapshot;
  const result = mapSignals(s).get(transfer.id)!;
  assert.equal(mapSignals({ ...s, title: 'Edited investigation' }), mapSignals(s));
  assert.deepEqual(
    mapSignals({ ...s, addressWarnings: {} })
      .get(transfer.id)
      ?.map((r) => r.role),
    ['exchange-outflow'],
  );
  assert.deepEqual(
    result.map((r) => [r.role, r.address]),
    [
      ['risk-target-reported', 'recipient'],
      ['exchange-outflow', exchange],
    ],
  );
  const e = s.transactions[0].events[0];
  const reversed = {
    ...e,
    source: e.target,
    target: e.source,
    sourceOwner: e.targetOwner,
    targetOwner: e.sourceOwner,
  };
  assert.deepEqual(
    mapSignals({ ...s, transactions: [{ ...tx, events: [reversed] }] })
      .get(e.id)
      ?.map((r) => r.role),
    ['risk-source-reported', 'exchange-inflow'],
  );
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Exercise the same offline gate used for large captures on every CI run.
test('Route audit pins the sample, rejects overlap and fails on a one-unit ledger error', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stria-routes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'Jupiter1.json'),
    baseline = join(dir, 'prior.json');
  const sample = [
    'cycle-external',
    'pro-rebate',
    'hylo-convert',
    'zero-alternate',
    'jupiter-multi-venue',
  ].map((name) => JSON.parse(readFileSync('tests/fixtures/' + name + '.json', 'utf8')));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/check-jupiter-coverage.ts', dir, ...args],
      { encoding: 'utf8' },
    );
  writeFileSync(file, JSON.stringify(sample));
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.reconciled, sample.length);
  writeFileSync(baseline, first.stdout);
  const overlap = run('-', '-', baseline);
  assert.notEqual(overlap.status, 0);
  assert.match(overlap.stderr, /Overlapping evaluation signature/);
  sample[0].meta.postBalances[0] = String(BigInt(sample[0].meta.postBalances[0]) + 1n);
  writeFileSync(file, JSON.stringify(sample));
  assert.match(run(baseline).stderr, /Capture changed/);
  const broken = run();
  assert.equal(broken.status, 1, broken.stderr);
  const after = JSON.parse(broken.stdout);
  assert.equal(after.reconciled, sample.length - 1);
  assert.deepEqual(
    after.failureGroups.find((g: { reason: string }) => g.reason === 'RPC balance mismatch')
      .signatures,
    [sample[0].transaction.signatures[0]],
  );
});

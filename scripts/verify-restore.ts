import { spawn } from 'node:child_process';
import pg from 'pg';
import { writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { config } from '../apps/api/config.js';
const backup = resolve(process.argv[2] ?? ''),
  manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));
const source = new pg.Client({ connectionString: config.database });
await source.connect();
const database = 'stria_restore_check_' + Date.now(),
  url = new URL(config.database);
url.pathname = '/' + database;
try {
  await source.query(
    `CREATE DATABASE "${database}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`,
  );
  await new Promise<void>((res, rej) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/restore.ts', backup], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (b) => (output += b));
    child.stderr.on('data', (b) => (output += b));
    child.on('error', rej);
    child.on('exit', (code) => (code === 0 ? res() : rej(new Error(output))));
  });
  const restored = new pg.Client({ connectionString: url.toString() });
  await restored.connect();
  try {
    for (const [table, count] of Object.entries(manifest.tables)) {
      assert.ok(
        [
          'traces',
          'revisions',
          'raw_transactions',
          'parsed_evidence',
          'imported_evidence',
          'shares',
          'jobs',
          'artifacts',
        ].includes(table),
      );
      assert.equal(
        Number((await restored.query(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n),
        count,
      );
    }
    const archive = JSON.parse(gunzipSync(await readFile(join(backup, 'database.json.gz')), {
      maxOutputLength: 512 * 1024 * 1024,
    }).toString());
    for (const revision of archive.data.revisions) {
      const match = await restored.query(
        'SELECT 1 FROM revisions WHERE trace_id=$1 AND revision=$2 AND snapshot=$3::jsonb',
        [revision.trace_id, revision.revision, JSON.stringify(revision.snapshot)],
      );
      assert.equal(match.rowCount, 1, `Snapshot mismatch for ${revision.trace_id} revision ${revision.revision}`);
    }
    assert.equal(Number((await restored.query('SELECT count(*) AS n FROM sessions')).rows[0].n), 0);
    await writeFile(
      '.stria/verification/restore-report.json',
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          database,
          backup,
          revisions: archive.data.revisions.length,
          allCountsMatch: true,
          allSnapshotsMatchArchive: true,
          sessionsExcluded: true,
        },
        null,
        2,
      ),
    );
    console.log('Verified backup restore:', archive.data.revisions.length, 'snapshots matched the archive');
  } finally {
    await restored.end();
  }
} finally {
  await source.end();
}

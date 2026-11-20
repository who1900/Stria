import { mkdir, readFile, copyFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { db, migrate } from '../apps/api/store.js';
import { config } from '../apps/api/config.js';
const directory = resolve(process.argv[2] ?? ''),
  root = resolve('.') + (process.platform === 'win32' ? '\\' : '/');
if (!process.argv[2] || !directory.startsWith(root))
  throw new Error('Pass a backup directory inside the Stria workspace');
const bytes = await readFile(join(directory, 'database.json.gz')),
  manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
if (createHash('sha256').update(bytes).digest('hex') !== manifest.checksum)
  throw new Error('Backup checksum mismatch');
const bundle = JSON.parse(gunzipSync(bytes, { maxOutputLength: 512 * 1024 * 1024 }).toString());
if (bundle.version !== 1) throw new Error('Unsupported backup version');
await migrate();
const client = await db.connect();
const tables = [
  'traces',
  'revisions',
  'raw_transactions',
  'parsed_evidence',
  'imported_evidence',
  'shares',
  'jobs',
  'artifacts',
];
try {
  await client.query('BEGIN');
  for (const table of tables)
    if ((await client.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount)
      throw new Error(
        'Restore requires an empty destination database; existing data is never overwritten',
      );
  const exports = resolve(config.data, 'exports');
  await mkdir(exports, { recursive: true });
  for (const row of bundle.data.artifacts) {
    if (row.path !== basename(row.path)) throw new Error('Invalid backup artifact path');
    const source = join(directory, 'artifacts', row.path),
      bytes = await readFile(source);
    if (createHash('sha256').update(bytes).digest('hex') !== row.checksum)
      throw new Error('Artifact checksum mismatch');
    row.path = join(exports, row.path);
    try {
      await copyFile(source, row.path, constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const existing = await readFile(row.path);
      if (createHash('sha256').update(existing).digest('hex') !== row.checksum)
        throw new Error('Existing export differs; refusing to overwrite it');
    }
  }
  for (const row of bundle.data.jobs) {
    if (['queued', 'running'].includes(row.state)) {
      row.state = 'partial';
      row.error = 'Restored from backup; resume explicitly';
    }
    row.cancel = false;
    delete row.params.renderToken;
  }
  for (const table of tables) {
    const validColumns = (
      await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",
        [table],
      )
    ).rows.map((r) => r.column_name);
    for (const row of bundle.data[table] ?? []) {
      const cols = Object.keys(row);
      if (cols.some((c) => !validColumns.includes(c))) throw new Error('Unknown backup column');
      await client.query(
        `INSERT INTO ${table} (${cols.map((c) => '"' + c + '"').join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`,
        cols.map((c) =>
          typeof row[c] === 'object' && row[c] !== null ? JSON.stringify(row[c]) : row[c],
        ),
      );
    }
  }
  await client.query('COMMIT');
  console.log('Restored verified snapshot and artifacts into empty database');
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
} finally {
  client.release();
  await db.end();
}

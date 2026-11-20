import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { db, migrate } from '../apps/api/store.js';
import { config } from '../apps/api/config.js';
export const tables = [
  'traces',
  'revisions',
  'raw_transactions',
  'parsed_evidence',
  'imported_evidence',
  'shares',
  'jobs',
  'artifacts',
] as const;
await migrate();
const directory = resolve(config.data, 'backups', new Date().toISOString().replace(/[:.]/g, '-')),
  client = await db.connect();
try {
  await mkdir(join(directory, 'artifacts'), { recursive: true });
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const data: Record<string, any[]> = {};
  for (const table of tables) data[table] = (await client.query(`SELECT * FROM ${table}`)).rows;
  await client.query('COMMIT');
  for (const row of data.artifacts) {
    const source = resolve(row.path);
    if (
      !source.startsWith(
        resolve(config.data, 'exports') + (process.platform === 'win32' ? '\\' : '/'),
      )
    )
      throw new Error('Artifact outside exports directory');
    const bytes = await readFile(source);
    if (createHash('sha256').update(bytes).digest('hex') !== row.checksum)
      throw new Error('Artifact checksum mismatch: ' + row.id);
    row.path = basename(source);
    await copyFile(source, join(directory, 'artifacts', row.path));
  }
  const payload = gzipSync(
    JSON.stringify({ version: 1, createdAt: new Date().toISOString(), data }),
  );
  await writeFile(join(directory, 'database.json.gz'), payload);
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify(
      {
        version: 1,
        checksum: createHash('sha256').update(payload).digest('hex'),
        tables: Object.fromEntries(tables.map((t) => [t, data[t].length])),
        sessions: 'excluded; sign in again',
        queue: 'jobs restored as resumable; pg-boss leases are not copied',
      },
      null,
      2,
    ),
  );
  console.log(directory);
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  throw e;
} finally {
  client.release();
  await db.end();
}

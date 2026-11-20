import pg from 'pg';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { config } from '../apps/api/config.js';
import { db, migrate } from '../apps/api/store.js';

// Offline, non-destructive migration for old Windows embedded installations.
const url = new URL(config.database);
if (url.hostname !== '127.0.0.1' || url.port !== '55432' || url.pathname !== '/stria')
  throw new Error('This migration only supports the local embedded Stria database');
const stamp = Date.now(),
  target = `stria_utf8_${stamp}`,
  backup = `stria_before_utf8_${stamp}`;
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const admin = new pg.Client({ connectionString: adminUrl.toString() });
const targetUrl = new URL(url);
targetUrl.pathname = '/' + target;
const next = new pg.Pool({ connectionString: targetUrl.toString() });
try {
  await admin.connect();
  if ((await db.query('SHOW server_encoding')).rows[0].server_encoding === 'UTF8') {
    console.log('Database already uses UTF8');
  } else {
    if ((await db.query("SELECT 1 FROM jobs WHERE state IN ('queued','running') LIMIT 1")).rowCount)
      throw new Error('Finish or cancel active jobs before migrating');
    if (
      (
        await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname='stria' AND pid <> $1", [
          (await db.query('SELECT pg_backend_pid() pid')).rows[0].pid,
        ])
      ).rowCount
    )
      throw new Error('Stop Stria and other database clients before migrating');
    await admin.query(
      `CREATE DATABASE ${quote(target)} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`,
    );
    await migrate(next);
    const tables = [
      'traces',
      'revisions',
      'raw_transactions',
      'parsed_evidence',
      'imported_evidence',
      'sessions',
      'shares',
      'jobs',
      'artifacts',
    ];
    const receipt: Record<string, { rows: number; sha256: string }> = {};
    for (const table of tables) {
      const rows = (
        await db.query(
          `SELECT to_jsonb(t)::text payload FROM ${quote(table)} t ORDER BY to_jsonb(t)::text COLLATE "C"`,
        )
      ).rows;
      const columns = (
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
          [table],
        )
      ).rows.map((r) => r.column_name);
      const client = await next.connect();
      try {
        await client.query('BEGIN');
        for (const row of rows) {
          const value = JSON.parse(row.payload);
          await client.query(
            `INSERT INTO ${quote(table)} (${columns.map(quote).join(',')}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')})`,
            columns.map((c) =>
              typeof value[c] === 'object' && value[c] !== null
                ? JSON.stringify(value[c])
                : value[c],
            ),
          );
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
      const copied = (
        await next.query(
          `SELECT to_jsonb(t)::text payload FROM ${quote(table)} t ORDER BY to_jsonb(t)::text COLLATE "C"`,
        )
      ).rows;
      const hash = (r: typeof rows) =>
        createHash('sha256')
          .update(r.map((x) => x.payload).join('\n'))
          .digest('hex');
      if (rows.length !== copied.length || hash(rows) !== hash(copied))
        throw new Error('Verification failed for ' + table);
      receipt[table] = { rows: rows.length, sha256: hash(rows) };
      console.log(`Verified ${table}: ${rows.length} rows`);
    }
    const unicode = 'Stria 🎈 中文';
    if (
      (await next.query('SELECT $1::jsonb value', [JSON.stringify({ unicode })])).rows[0].value
        .unicode !== unicode
    )
      throw new Error('Unicode round-trip failed');
    await next.end();
    await db.end();
    await admin.query(`ALTER DATABASE stria RENAME TO ${quote(backup)}`);
    try {
      await admin.query(`ALTER DATABASE ${quote(target)} RENAME TO stria`);
    } catch (e) {
      await admin.query(`ALTER DATABASE ${quote(backup)} RENAME TO stria`);
      throw e;
    }
    await mkdir('.stria/verification', { recursive: true });
    await writeFile(
      '.stria/verification/utf8-migration.json',
      JSON.stringify(
        { checkedAt: new Date().toISOString(), backup, encoding: 'UTF8', tables: receipt },
        null,
        2,
      ),
    );
    console.log(`Migrated to UTF8; original preserved as ${backup}`);
  }
} finally {
  if (!next.ended) await next.end();
  if (!db.ended) await db.end();
  await admin.end();
}

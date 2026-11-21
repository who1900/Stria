import { decodeOkxSwap, OKX_ROUTER } from '../../packages/core/okx-swap.js';
import { evidenceHash } from '../../packages/core/evidence.js';
import { resolveTokenSymbols } from './token-metadata.js';
import pg from 'pg';
import { withCatalog } from './address-catalog.js';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import type { Snapshot } from '../../packages/core/types.js';
export const db = new pg.Pool({ connectionString: config.database, max: 8 });
export async function migrate(pool = db) {
  const encoding = (await pool.query('SHOW server_encoding')).rows[0].server_encoding;
  if (encoding !== 'UTF8')
    throw new Error(
      `Stria requires a UTF8 database (found ${encoding}). Stop Stria and run npx tsx scripts/migrate-utf8.ts; the original database is preserved.`,
    );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS traces(id text PRIMARY KEY,title text NOT NULL,latest integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE traces ADD COLUMN IF NOT EXISTS trashed_at timestamptz;
    CREATE TABLE IF NOT EXISTS revisions(trace_id text REFERENCES traces(id),revision integer NOT NULL,snapshot jsonb NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(trace_id,revision));
    CREATE TABLE IF NOT EXISTS raw_transactions(signature text PRIMARY KEY,payload jsonb NOT NULL,source text NOT NULL,fetched_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS parsed_evidence(signature text PRIMARY KEY,payload jsonb NOT NULL,fetched_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS imported_evidence(hash text PRIMARY KEY,signature text NOT NULL,payload jsonb NOT NULL,fetched_at timestamptz DEFAULT now());
    ALTER TABLE imported_evidence ADD COLUMN IF NOT EXISTS parsed jsonb;
    CREATE TABLE IF NOT EXISTS sessions(token text PRIMARY KEY,expires_at timestamptz NOT NULL);
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS workspace text;
    ALTER TABLE traces ADD COLUMN IF NOT EXISTS workspace text;
    CREATE INDEX IF NOT EXISTS traces_workspace_created ON traces(workspace,created_at DESC);
    CREATE TABLE IF NOT EXISTS shares(token text PRIMARY KEY,trace_id text REFERENCES traces(id),revision integer NOT NULL,revoked boolean DEFAULT false,created_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS jobs(id text PRIMARY KEY,trace_id text REFERENCES traces(id),kind text NOT NULL,state text NOT NULL DEFAULT 'queued',progress jsonb NOT NULL DEFAULT '{}',params jsonb NOT NULL,cancel boolean DEFAULT false,error text,artifact text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE INDEX IF NOT EXISTS jobs_trace ON jobs(trace_id,created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_single_active ON jobs(trace_id,kind) WHERE kind IN ('trace','export') AND state IN ('queued','running');
    CREATE TABLE IF NOT EXISTS artifacts(id text PRIMARY KEY,trace_id text REFERENCES traces(id),revision integer NOT NULL,path text NOT NULL,mime text NOT NULL,checksum text NOT NULL,created_at timestamptz DEFAULT now());
  `);
}
export async function getTrace(id: string, revision?: number): Promise<Snapshot> {
  const r = await db.query(
    `SELECT r.snapshot FROM revisions r JOIN traces t ON t.id=r.trace_id WHERE t.id=$1 AND r.revision=COALESCE($2,t.latest)`,
    [id, revision ?? null],
  );
  if (!r.rowCount) throw Object.assign(new Error('Investigation not found'), { statusCode: 404 });
  const snapshot: Snapshot = r.rows[0].snapshot;
  if (revision === undefined) {
    const old = snapshot.transactions.filter(
      (t) =>
        !t.failed &&
        t.instructionPrograms?.includes(OKX_ROUTER) &&
        !t.actions.some((a) => a.program === OKX_ROUTER),
    );
    if (old.length) {
      const records = await db.query(
        'SELECT signature,payload FROM raw_transactions WHERE signature=ANY($1) UNION ALL SELECT signature,payload FROM imported_evidence WHERE hash=ANY($2)',
        [old.map((t) => t.signature), old.map((t) => t.evidenceId).filter(Boolean)],
      );
      const bySignature = new Map(old.map((t) => [t.signature, t]));
      for (const row of records.rows) {
        const tx = bySignature.get(row.signature),
          raw = row.payload.result ?? row.payload;
        if (tx && evidenceHash(raw) === tx.hash) decodeOkxSwap(tx, raw);
      }
    }
  }
  await resolveTokenSymbols(r.rows[0].snapshot.transactions);
  return revision === undefined ? withCatalog(r.rows[0].snapshot) : r.rows[0].snapshot;
}
export async function saveTrace(
  s: Snapshot,
  expected = s.revision,
  workspace: string | null = null,
): Promise<Snapshot> {
  await resolveTokenSymbols(s.transactions);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const row = await client.query('SELECT latest FROM traces WHERE id=$1 FOR UPDATE', [s.id]);
    if (row.rowCount && row.rows[0].latest !== expected)
      throw Object.assign(new Error('Investigation changed. Reload before saving.'), {
        statusCode: 409,
      });
    const next = {
      ...withCatalog(s),
      savedAt: new Date().toISOString(),
      revision: row.rowCount ? expected + 1 : 1,
    };
    if (!row.rowCount)
      await client.query('INSERT INTO traces(id,title,latest,workspace) VALUES($1,$2,$3,$4)', [
        s.id,
        s.title,
        next.revision,
        workspace,
      ]);
    else
      await client.query('UPDATE traces SET title=$2,latest=$3 WHERE id=$1', [
        s.id,
        s.title,
        next.revision,
      ]);
    await client.query('INSERT INTO revisions(trace_id,revision,snapshot) VALUES($1,$2,$3)', [
      s.id,
      next.revision,
      JSON.stringify(next),
    ]);
    await client.query('COMMIT');
    return next;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
export async function updateJob(
  id: string,
  state: string,
  progress: unknown = {},
  error: string | null = null,
) {
  await db.query('UPDATE jobs SET state=$2,progress=$3,error=$4,updated_at=now() WHERE id=$1', [
    id,
    state,
    JSON.stringify(progress),
    error,
  ]);
}
export const uid = () => randomUUID();

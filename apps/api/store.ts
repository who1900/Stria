import { registry } from './registry.js';
import { decodeOkxSwap, OKX_ROUTER } from '../../packages/core/okx-swap.js';
import { needsPoolSwaps } from '../../packages/core/pool-swaps.js';
import { upgradePoolSwaps } from '../../packages/core/normalize.js';
import {
  decodeMovementEvidence,
  needsMovementEvidence,
} from '../../packages/core/movement-evidence.js';
import { evidenceHash } from '../../packages/core/evidence.js';
import { resolveTokenSymbols } from './token-metadata.js';
import pg from 'pg';
import { withCatalog } from './address-catalog.js';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { calculationVersion, type Snapshot } from '../../packages/core/types.js';
import { caseOpening, openingEvents, type CaseOpening } from '../../packages/core/case-opening.js';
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
    ALTER TABLE revisions ADD COLUMN IF NOT EXISTS opening jsonb;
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
async function withVerifiedEvidence(
  transactions: Snapshot['transactions'],
  decode: (tx: Snapshot['transactions'][number], raw: any) => void,
) {
  if (!transactions.length) return;
  const records = await db.query(
    'SELECT signature,payload FROM raw_transactions WHERE signature=ANY($1) UNION ALL SELECT signature,payload FROM imported_evidence WHERE hash=ANY($2)',
    [transactions.map((t) => t.signature), transactions.map((t) => t.evidenceId).filter(Boolean)],
  );
  const bySignature = new Map(transactions.map((t) => [t.signature, t]));
  for (const row of records.rows) {
    const tx = bySignature.get(row.signature),
      raw = row.payload.result ?? row.payload;
    if (tx && evidenceHash(raw) === tx.hash) decode(tx, raw);
  }
}

// Backfill only the requested swap when inspecting older revisions. Opening a
// large investigation should not fetch every transaction's raw evidence.
export async function ensurePoolSwaps(transactions: Snapshot['transactions']) {
  await withVerifiedEvidence(transactions.filter(needsPoolSwaps), (tx, raw) =>
    upgradePoolSwaps(tx, raw, registry),
  );
}

export async function getTrace(
  id: string,
  revision?: number,
  refresh = revision === undefined,
  symbols: 'refresh' | 'saved' = 'refresh',
): Promise<Snapshot> {
  const r = await db.query(
    `SELECT r.snapshot FROM revisions r JOIN traces t ON t.id=r.trace_id WHERE t.id=$1 AND r.revision=COALESCE($2,t.latest)`,
    [id, revision ?? null],
  );
  if (!r.rowCount) throw Object.assign(new Error('Investigation not found'), { statusCode: 404 });
  const snapshot: Snapshot = r.rows[0].snapshot;
  if (refresh) {
    const old = snapshot.transactions.filter(
      (t) =>
        needsMovementEvidence(t) ||
        (!t.failed &&
          t.instructionPrograms?.includes(OKX_ROUTER) &&
          !t.actions.some((a) => a.program === OKX_ROUTER)),
    );
    await withVerifiedEvidence(old, (tx, raw) => {
      decodeOkxSwap(tx, raw);
      decodeMovementEvidence(tx, raw);
    });
  }
  await resolveTokenSymbols(snapshot.transactions, symbols);
  return refresh ? withCatalog(snapshot) : snapshot;
}

export async function getCaseOpening(id: string, revision?: number): Promise<CaseOpening> {
  const { rows } = await db.query(
    'SELECT r.opening,r.revision FROM traces t JOIN revisions r ON r.trace_id=t.id AND r.revision=COALESCE($2,t.latest) WHERE t.id=$1',
    [id, revision ?? null],
  );
  if (!rows.length) throw Object.assign(new Error('Investigation not found'), { statusCode: 404 });
  if (rows[0].opening) return rows[0].opening;
  // Earlier revisions predate the preview column. Retrieve only their saved display settings
  // and relevant movements, without transferring or enriching the full journal to show a map.
  const rev = rows[0].revision;
  const meta = (
    await db.query(
      `SELECT snapshot->>'title' AS title, snapshot->>'rootEventId' AS "rootEventId",
    snapshot->'view' AS view, snapshot->'labels' AS labels, snapshot->'prices' AS prices,
    snapshot->'coverage' AS coverage,
    jsonb_array_length(snapshot->'transactions') AS total FROM revisions WHERE trace_id=$1 AND revision=$2`,
      [id, rev],
    )
  ).rows[0];
  const { ids } = openingEvents(meta);
  const signatures = [...new Set(ids.map((id) => id.split(':', 1)[0]))];
  const { rows: transactions } = await db.query(
    `SELECT tx->>'signature' AS signature,
    (tx->>'failed')::boolean AS failed, tx->'events' AS events FROM revisions,
    LATERAL jsonb_array_elements(snapshot->'transactions') AS tx
    WHERE trace_id=$1 AND revision=$2 AND (cardinality($3::text[]) = 0 OR tx->>'signature' = ANY($3))
    LIMIT $4`,
    [id, rev, signatures, ids.length || 12],
  );
  const preview = caseOpening({ ...meta, id, revision: rev, transactions }, meta.total);
  await db.query(
    'UPDATE revisions SET opening=$3 WHERE trace_id=$1 AND revision=$2 AND opening IS NULL',
    [id, rev, JSON.stringify(preview)],
  );
  return preview;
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
      calculationVersion,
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
    await client.query(
      'INSERT INTO revisions(trace_id,revision,snapshot,opening) VALUES($1,$2,$3,$4)',
      [s.id, next.revision, JSON.stringify(next), JSON.stringify(caseOpening(next))],
    );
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

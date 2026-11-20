import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { boss, startQueue } from '../apps/api/queue.js';
import { db, getTrace, uid } from '../apps/api/store.js';
import { config } from '../apps/api/config.js';
const path = '.stria/verification/restart-pending.json';
try {
  if (process.argv[2] === 'prepare') {
    await startQueue();
    const previous = JSON.parse(await readFile('.stria/verification/jobs-report.json', 'utf8')),
      s = await getTrace(previous.traceId),
      raw = JSON.parse(await readFile('tests/fixtures/jupiter.json', 'utf8')),
      root = s.transactions.flatMap((t) => t.events).find((e) => e.id === s.rootEventId)!;
    const id = uid(),
      params = {
        address: raw.transaction.message.accountKeys[0].pubkey,
        depth: 1,
        maxCalls: 15,
        maxTransactions: 10,
        maxNodes: 2,
        maxSeconds: 30,
        toSlot: root.slot + 10,
        rootEventId: root.id,
        days: s.days,
      },
      client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query("INSERT INTO jobs(id,trace_id,kind,params) VALUES($1,$2,'trace',$3)", [
        id,
        s.id,
        JSON.stringify(params),
      ]);
      await boss.send(
        'trace',
        { id },
        { startAfter: 60, db: { executeSql: (sql, values) => client.query(sql, values) } },
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await writeFile(
      path,
      JSON.stringify({
        id,
        preparedAt: new Date().toISOString(),
        state: 'queued',
        delaySeconds: 60,
      }),
    );
    console.log('Queued delayed verification task; restart the launcher now');
  } else {
    const pending = JSON.parse(await readFile(path, 'utf8'));
    let job: any;
    for (let i = 0; i < 90; i++) {
      job = (await db.query('SELECT state,progress,error FROM jobs WHERE id=$1', [pending.id]))
        .rows[0];
      if (['partial', 'completed', 'failed', 'cancelled'].includes(job?.state)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(['partial', 'completed'].includes(job?.state), JSON.stringify(job));
    const health = (await (
        await fetch(`http://127.0.0.1:${config.port}/api/health`)
      ).json()) as any,
      execution = (
        await db.query("SELECT started_on,completed_on FROM pgboss.job WHERE data->>'id'=$1", [
          pending.id,
        ])
      ).rows[0];
    assert.ok(
      Date.parse(pending.preparedAt) < Date.parse(health.startedAt),
      'Server must restart after enqueue',
    );
    assert.ok(
      Date.parse(health.startedAt) < +new Date(execution.started_on),
      'Job must start after server restart',
    );
    await writeFile(
      '.stria/verification/restart-report.json',
      JSON.stringify(
        {
          ...pending,
          serverStartedAt: health.startedAt,
          execution,
          verifiedAt: new Date().toISOString(),
          result: job,
        },
        null,
        2,
      ),
    );
    console.log('Queued task survived launcher restart and ran:', job.state);
  }
} finally {
  await boss.stop();
  await db.end();
}

import { request } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { config } from '../apps/api/config.js';
import { db } from '../apps/api/store.js';
const api = await request.newContext({ baseURL: `http://127.0.0.1:${config.port}` });
const send = async (method: 'post' | 'patch' | 'get', path: string, data?: any) => {
  const r = await api[method](path, { data });
  assert.ok(r.ok(), `${path}: ${await r.text()}`);
  return r.json();
};
try {
  await send('post', '/api/session', { password: config.password });
  const raw = JSON.parse(await readFile('tests/fixtures/jupiter.json', 'utf8'));
  let s = await send('post', '/api/traces', { query: raw.transaction.signatures[0] });
  const e = s.transactions.flatMap((t: any) => t.events).find((e: any) => e.kind === 'transfer');
  s = await send('patch', '/api/traces/' + s.id, {
    revision: s.revision,
    rootEventId: e.id,
    rootAmount: e.amount,
    title: 'Pagination and task verification',
  });
  const owner = raw.transaction.message.accountKeys[0].pubkey;
  async function wait(id: string) {
    for (let i = 0; i < 100; i++) {
      const rows = await send('get', '/api/traces/' + s.id + '/jobs'),
        j = rows.find((j: any) => j.id === id);
      if (['completed', 'partial', 'failed', 'cancelled'].includes(j.state)) return j;
      await new Promise((r) => setTimeout(r, 700));
    }
    throw new Error('Job timeout');
  }
  const a = await send('post', '/api/traces/' + s.id + '/expand', {
    address: owner,
    depth: 1,
    maxCalls: 15,
    maxTransactions: 10,
    maxNodes: 2,
    maxSeconds: 30,
  });
  const first = await wait(a.id);
  assert.equal(first.state, 'partial', first.error);
  const snapshot1 = (await send('get', '/api/traces/' + s.id)).snapshot;
  const cursor = snapshot1.coverage.find((c: any) => c.address === owner)?.cursor;
  assert.ok(cursor);
  const b = await send('post', '/api/jobs/' + a.id + '/resume');
  const second = await wait(b.id);
  assert.equal(second.state, 'partial', second.error);
  const snapshot2 = (await send('get', '/api/traces/' + s.id)).snapshot;
  assert.equal(snapshot1.cutoffSlot, snapshot2.cutoffSlot);
  assert.notEqual(snapshot2.coverage.find((c: any) => c.address === owner)?.cursor, cursor);
  assert.ok(snapshot2.transactions.length > snapshot1.transactions.length);
  const c = await send('post', '/api/traces/' + s.id + '/expand', {
    address: owner,
    depth: 6,
    maxCalls: 100,
    maxTransactions: 1000,
    maxNodes: 20,
  });
  await send('post', '/api/jobs/' + c.id + '/cancel');
  const cancelled = await wait(c.id);
  assert.equal(cancelled.state, 'cancelled', cancelled.error);
  const bundle = await send('get', '/api/traces/' + s.id + '/bundle');
  const imported = await send('post', '/api/import', bundle);
  assert.equal(imported.rootEventId, snapshot2.rootEventId);
  assert.equal(imported.rootAmount, snapshot2.rootAmount);
  assert.equal(imported.transactions.length, snapshot2.transactions.length);
  assert.ok(imported.transactions.every((t: any) => t.source === 'User-imported RPC response'));
  await writeFile(
    '.stria/verification/jobs-report.json',
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        traceId: s.id,
        first: first.state,
        resumed: second.state,
        cancelled: cancelled.state,
        transactions: [snapshot1.transactions.length, snapshot2.transactions.length],
        cutoffPreserved: true,
        cursorAdvanced: true,
        bundleRoundtrip: true,
      },
      null,
      2,
    ),
  );
  console.log('Job verification passed; bounded pages, resume, cancellation, evidence import');
} finally {
  await api.dispose();
  await db.end();
}

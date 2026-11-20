import { config } from '../apps/api/config.js';
import { db } from '../apps/api/store.js';
import { writeFile } from 'node:fs/promises';
let cookie = '';
async function api(path: string, data?: unknown, method = data ? 'POST' : 'GET') {
  const r = await fetch(`http://127.0.0.1:${config.port}/api${path}`, {
    method,
    headers: { cookie, ...(data ? { 'content-type': 'application/json' } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return r.json() as Promise<any>;
}
try {
  await api('/session', { password: config.password });
  const funding = process.argv[2] === '--funding';
  const resumeTrace = funding ? undefined : process.argv[2];
  const address = funding
    ? 'EEa2rVJwrvs8xNkmAEU9JPqmLwJrJj754H3CwdxNWSpu'
    : 'HHMRFVNpm9J7Tjm8edWR2XRXUyZyqtreCS79nYiQpuNh';
  let s = resumeTrace
    ? (await api('/traces/' + resumeTrace)).snapshot
    : await api('/traces', {
        query: funding
          ? '5kyGMc99W28BnkNJ6Q48d4coeVsL7wzrSws2CZjDnPTq1KWvRqQxsz8rj9ZEpctLh76JzfqemhiiJtk4VhhZXki7'
          : '4kJkNYSGZs4nkArDQuaHW5ueUBUwWQgFJffpDsa7t35vv4CD8UwUDwZ2pqG5Pk662Er3JPorGcwzGARhxSzwH6zm',
      });
  if (!resumeTrace) {
    const root = s.transactions
      .flatMap((t: any) => t.events)
      .find((e: any) => e.target === address && e.kind === 'transfer');
    if (!root) throw new Error('Expected observed transfer missing');
    s = await api(
      '/traces/' + s.id,
      {
        revision: s.revision,
        rootEventId: root.id,
        rootAmount: root.amount,
        title: 'Live multihop — active wallets',
        days: 1,
      },
      'PATCH',
    );
  }
  const started = Date.now();
  let job = await api('/traces/' + s.id + '/expand', {
    address,
    depth: 4,
    maxCalls: 150,
    maxTransactions: funding ? 60 : 1500,
    maxNodes: 200,
    maxSeconds: 180,
  });
  const runs = [];
  console.log(JSON.stringify({ traceId: s.id, jobId: job.id }));
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const j = (await api('/traces/' + s.id + '/jobs')).find((j: any) => j.id === job.id);
    console.log(JSON.stringify({ state: j.state, progress: j.progress, error: j.error }));
    if (['completed', 'partial', 'failed', 'cancelled'].includes(j.state)) {
      const final = await api('/traces/' + s.id);
      const transfers = final.snapshot.transactions.flatMap((t: any) =>
        t.events
          .filter(
            (e: any) =>
              e.kind === 'transfer' &&
              e.asset.mint === 'SOL' &&
              !e.actionId &&
              BigInt(final.result.allocations[e.id]?.amount ?? '0') > 0n,
          )
          .map((e: any) => ({
            signature: t.signature,
            slot: t.slot,
            from: e.source,
            to: e.target,
            amount: e.amount,
            allocation: final.result.allocations[e.id],
          })),
      );
      runs.push({
        job: j,
        cutoffSlot: final.snapshot.cutoffSlot,
        transactions: final.snapshot.transactions.length,
        coverage: final.snapshot.coverage,
      });
      if (
        funding &&
        j.state === 'partial' &&
        /limit reached|budget reached/.test(j.error) &&
        runs.length < 4
      ) {
        job = await api('/jobs/' + j.id + '/resume', {}, 'POST');
        continue;
      }
      await writeFile(
        '.stria/verification/live-multihop.json',
        JSON.stringify(
          {
            checkedAt: new Date().toISOString(),
            elapsedMs: Date.now() - started,
            job: j,
            runs,
            ...final,
            transfers,
          },
          null,
          2,
        ),
      );
      console.log(
        JSON.stringify({
          traceId: s.id,
          elapsedMs: Date.now() - started,
          transactions: final.snapshot.transactions.length,
          coverage: final.snapshot.coverage.length,
          transfers: transfers.filter((e: any) => BigInt(e.amount) > 50_000_000n),
          warnings: final.result.warnings.slice(0, 4),
        }),
      );
      break;
    }
    if (Date.now() - started > 360000) throw new Error('Trace job exceeded verification deadline');
  }
} finally {
  await db.end();
}

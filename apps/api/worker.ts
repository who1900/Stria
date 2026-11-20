import type { Snapshot } from '../../packages/core/types.js';
import { swapProceedsAtAuthority } from '../../packages/core/swap-proceeds.js';
import { serviceBoundary } from '../../packages/core/entities.js';
import { migrate, db, getTrace, saveTrace, updateJob } from './store.js';
import { boss, startQueue } from './queue.js';
import { Provider } from './provider.js';
import { coordination } from '../../packages/core/trace.js';
import { discoverFrontier } from '../../packages/core/frontier.js';
import { exportVideo } from './export.js';
await migrate();
await startQueue();
async function trace(id: string) {
  const row = (await db.query('SELECT * FROM jobs WHERE id=$1', [id])).rows[0];
  if (!row) return;
  if (!['queued', 'running'].includes(row.state)) return;
  let s = await getTrace(row.trace_id);
  const root = s.transactions.flatMap((t) => t.events).find((e) => e.id === s.rootEventId);
  if (!root) throw new Error('Origin event not found');
  const p = row.params,
    cancelled = async () =>
      (await db.query('SELECT cancel FROM jobs WHERE id=$1', [id])).rows[0]?.cancel === true;
  if (await cancelled()) {
    await updateJob(id, 'cancelled', { phase: 'Cancelled before starting' });
    return;
  }
  if (p.rootEventId && p.rootEventId !== root.id)
    throw new Error('Origin changed; start a new task');
  if (p.days !== undefined && p.days !== s.days)
    throw new Error('Research window changed; start a new task');
  const provider = new Provider(p.maxCalls, cancelled),
    toSlot = p.toSlot ?? (await provider.rpc('getSlot', [{ commitment: 'finalized' }]));
  p.toSlot = toSlot;
  p.rootEventId = root.id;
  p.days ??= s.days;
  await db.query('UPDATE jobs SET params=$2 WHERE id=$1', [id, JSON.stringify(p)]);
  const endTime = root.time === null ? undefined : root.time + p.days * 86400;
  const added = new Map<string, Snapshot['transactions'][number]>();
  const proceeds = swapProceedsAtAuthority(s, p.address);
  const startAddress = proceeds?.owner ?? p.address;
  let frontier: { address: string; depth: number }[] = [{ address: startAddress, depth: 1 }];
  const visited = new Set<string>(),
    depths = new Map<string, number>([[startAddress, 1]]);
  let pages = 0,
    total = 0,
    fetchedAddresses = 0,
    reason = '';
  let boundaries = new Map<string, string>();
  let lastAddress = startAddress;
  const deadline = Date.now() + (p.maxSeconds ?? 180) * 1000,
    stops = new Set<string>();
  await updateJob(id, 'running', { phase: 'Fetching history', pages: 0, requests: 0 });
  while (frontier.length) {
    if (await cancelled()) {
      reason = 'Cancelled by user';
      break;
    }
    if (Date.now() >= deadline) {
      reason = 'Time limit reached';
      break;
    }
    const node = frontier.shift()!;
    lastAddress = node.address;
    if (visited.has(node.address) || node.address.startsWith('system:')) continue;
    visited.add(node.address);
    const stop = serviceBoundary(s, node.address);
    if (stop && node.address !== startAddress) continue;
    const previous = s.coverage.find(
      (c) =>
        c.scope === 'research-window' &&
        c.fromTime === undefined &&
        c.toTime === endTime &&
        c.address === node.address &&
        c.fromSlot === root.slot &&
        c.toSlot === toSlot,
    );
    let cursor = previous?.cursor;
    let coveredTransactions = previous?.transactions ?? 0;
    if (previous?.status !== 'complete') {
      if (fetchedAddresses >= p.maxNodes || total >= p.maxTransactions) {
        reason =
          fetchedAddresses >= p.maxNodes ? 'Account limit reached' : 'Transaction limit reached';
        break;
      }
      fetchedAddresses++;
    }
    if (previous?.status !== 'complete')
      do {
        if (await cancelled()) {
          reason = 'Cancelled by user';
          break;
        }
        if (Date.now() >= deadline) {
          reason = 'Time limit reached';
          break;
        }
        try {
          const h = await provider.history(
            node.address,
            root.slot,
            toSlot,
            cursor,
            endTime,
            Math.min(100, p.maxTransactions - total),
          );
          pages++;
          total += h.transactions.length;
          coveredTransactions += h.transactions.length;
          h.coverage.transactions = coveredTransactions;
          const live = await getTrace(s.id);
          if (live.rootEventId !== s.rootEventId || live.days !== p.days)
            throw new Error('Origin or window changed during tracing. Start a new task.');
          const map = new Map(live.transactions.map((t) => [t.signature, t]));
          for (const tx of h.transactions)
            if (!map.has(tx.signature)) {
              map.set(tx.signature, tx);
              added.set(tx.signature, tx);
            }
          s = {
            ...live,
            transactions: [...map.values()],
            coverage: [
              ...live.coverage.filter(
                (c) =>
                  !(
                    c.scope === 'research-window' &&
                    c.fromTime === undefined &&
                    c.address === node.address &&
                    c.fromSlot === root.slot &&
                    c.toSlot === toSlot &&
                    c.toTime === endTime
                  ),
              ),
              { ...h.coverage, scope: 'research-window' },
            ],
            cutoffSlot: toSlot,
          };
          s.groups = coordination(s);
          s = await saveTrace(s);
          cursor = h.coverage.cursor;
          await updateJob(id, 'running', {
            phase: 'Following transfers',
            pages,
            requests: provider.calls,
            creditsEstimate: provider.credits,
            transactions: s.transactions.length,
            addresses: visited.size,
            frontier: frontier.length,
            address: node.address,
          });
          if (total >= p.maxTransactions && cursor) {
            reason = 'Transaction limit reached';
            break;
          }
        } catch (e) {
          reason = (e as Error).message;
          break;
        }
      } while (cursor);
    if (reason) break;
    const discovered = discoverFrontier(
      endTime === undefined
        ? s
        : {
            ...s,
            transactions: s.transactions.filter((tx) => tx.time === null || tx.time <= endTime),
          },
      depths,
      visited,
      p.depth,
    );
    frontier = discovered.frontier;
    boundaries = discovered.boundaries;
    stops.clear();
    discovered.stops.forEach((reason) => stops.add(reason));
  }
  if (proceeds)
    boundaries.set(p.address, proceeds.protocol + ' swap output received by ' + proceeds.owner);
  if (reason) boundaries.set(lastAddress, reason);
  if (!reason) {
    if (s.coverage.some((c) => visited.has(c.address) && c.status === 'partial'))
      stops.add('Some account history windows remain partial');
    reason = [...stops].join('; ');
  }
  const last = await getTrace(s.id);
  if (!(await cancelled())) {
    await updateJob(id, 'running', {
      phase: 'Enriching prices',
      pages,
      requests: provider.calls,
      transactions: last.transactions.length,
    });
    if (added.size)
      await saveTrace({
        ...last,
        prices: [...last.prices, ...(await provider.priceEvidence([...added.values()]))],
      });
  }
  if (await cancelled()) reason = 'Cancelled by user';
  await updateJob(
    id,
    reason ? (reason.includes('Cancelled') ? 'cancelled' : 'partial') : 'completed',
    {
      boundaries: Object.fromEntries(boundaries),
      ...(proceeds ? { proceeds } : {}),
      phase: reason || 'Trace complete within requested depth',
      pages,
      requests: provider.calls,
      creditsEstimate: provider.credits,
      addresses: visited.size,
      transactions: s.transactions.length,
    },
    reason || null,
  );
}
await boss.work<{ id: string }>('trace', { localConcurrency: 2 }, async (jobs) => {
  for (const job of jobs) {
    try {
      await trace(job.data.id);
    } catch (e) {
      const cancelled = (await db.query('SELECT cancel FROM jobs WHERE id=$1', [job.data.id]))
        .rows[0]?.cancel;
      await updateJob(job.data.id, cancelled ? 'cancelled' : 'failed', {}, (e as Error).message);
    }
  }
});
await boss.work<{ id: string }>('export', { localConcurrency: 1 }, async (jobs) => {
  for (const job of jobs) {
    try {
      await exportVideo(job.data.id);
    } catch (e) {
      await updateJob(job.data.id, 'failed', {}, (e as Error).message);
    }
  }
});
console.log('Stria worker ready');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, async () => {
    await boss.stop();
    await db.end();
    process.exit(0);
  });

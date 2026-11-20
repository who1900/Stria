import { mkdir, writeFile } from 'node:fs/promises';
import { Provider, registry } from '../apps/api/provider.js';
import { db, migrate } from '../apps/api/store.js';
await migrate();
await mkdir('tests/fixtures', { recursive: true });
const p = new Provider(100),
  report: any[] = [];
try {
  for (const spec of registry.programs) {
    try {
      const recent = await p.rpc('getSignaturesForAddress', [
        spec.address,
        { limit: 8, commitment: 'finalized' },
      ]);
      const sig = recent.find((r: any) => !r.err)?.signature;
      if (!sig) {
        report.push({ protocol: spec.name, error: 'No successful recent transaction' });
        continue;
      }
      const tx = await p.transaction(sig),
        name = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const raw = (await db.query('SELECT payload FROM raw_transactions WHERE signature=$1', [sig]))
        .rows[0].payload;
      await writeFile(`tests/fixtures/${name}.json`, JSON.stringify(raw, null, 2));
      const r = {
        protocol: spec.name,
        signature: sig,
        events: tx.events.length,
        actions: tx.actions.map((a) => ({
          protocol: a.protocol,
          instruction: a.instruction,
          kind: a.kind,
          swap: !!a.swap,
          bridge: a.bridge,
        })),
        warnings: tx.warnings,
      };
      report.push(r);
      console.log(JSON.stringify(r));
    } catch (e) {
      const r = { protocol: spec.name, error: (e as Error).message };
      report.push(r);
      console.log(JSON.stringify(r));
    }
  }
  const raw = JSON.parse(
    await (await import('node:fs/promises')).readFile('tests/fixtures/jupiter.json', 'utf8'),
  );
  const owner = raw.transaction.message.accountKeys[0].pubkey;
  const h = await p.history(owner, raw.slot, raw.slot + 10);
  console.log(JSON.stringify({ history: h.coverage, transactions: h.transactions.length }));
  await writeFile(
    'tests/fixtures/capture-report.json',
    JSON.stringify({ capturedAt: new Date().toISOString(), calls: p.calls, report }, null, 2),
  );
} finally {
  await db.end();
}

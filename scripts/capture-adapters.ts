import { Provider, registry } from '../apps/api/provider.js';
import { db, migrate } from '../apps/api/store.js';
import { writeFile } from 'node:fs/promises';
await migrate();
const p = new Provider(100);
try {
  for (const name of process.argv.slice(2)) {
    const spec = registry.programs.find((p) => p.name === name);
    if (!spec) throw new Error('Unknown adapter ' + name);
    const recent = await p.rpc('getSignaturesForAddress', [
      spec.address,
      { limit: 40, commitment: 'finalized' },
    ]);
    let found = false;
    for (const item of recent.filter((s: any) => !s.err).slice(0, 16)) {
      const tx = await p.transaction(item.signature);
      if (!tx.actions.some((a) => a.program === spec.address && (a.swap || a.bridge))) continue;
      const name = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const raw = (
        await db.query('SELECT payload FROM raw_transactions WHERE signature=$1', [item.signature])
      ).rows[0].payload;
      const parsed = (
        await db.query('SELECT payload FROM parsed_evidence WHERE signature=$1', [item.signature])
      ).rows[0]?.payload;
      await writeFile(`tests/fixtures/${name}.json`, JSON.stringify(raw, null, 2));
      if (parsed)
        await writeFile(`tests/fixtures/${name}-parsed.json`, JSON.stringify(parsed, null, 2));
      console.log(
        JSON.stringify({
          protocol: spec.name,
          signature: item.signature,
          actions: tx.actions
            .filter((a) => a.swap || a.bridge)
            .map((a) => ({ p: a.protocol, ix: a.instruction, bridge: a.bridge })),
          warnings: tx.warnings,
        }),
      );
      found = true;
      break;
    }
    if (!found)
      console.log(
        JSON.stringify({
          protocol: name,
          status: 'No supported outbound/swap in bounded recent sample',
        }),
      );
  }
} finally {
  console.log('Requests:', p.calls);
  await db.end();
}

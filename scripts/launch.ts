import { spawn, type ChildProcess } from 'node:child_process';
import pg from 'pg';
import { config } from '../apps/api/config.js';
export async function launch(dev: boolean) {
  const children: ChildProcess[] = [];
  const run = (args: string[]) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true });
    children.push(child);
    child.on('exit', (code) => {
      if (code) console.error(`Process exited: ${args.join(' ')} (${code})`);
    });
    return child;
  };
  let ready = false;
  const client = new pg.Client({ connectionString: config.database });
  try {
    await client.connect();
    ready = true;
  } catch {
  } finally {
    await client.end().catch(() => {});
  }
  if (!ready) {
    if (!config.database.includes('127.0.0.1:55432'))
      throw new Error('Configured database is not reachable');
    run(['--import', 'tsx', 'scripts/database.ts']);
    for (let i = 0; i < 60; i++) {
      const c = new pg.Client({ connectionString: config.database });
      try {
        await c.connect();
        ready = true;
      } catch {
      } finally {
        await c.end().catch(() => {});
      }
      if (ready) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!ready) throw new Error('Local PostgreSQL startup failed');
  const { migrate } = await import('../apps/api/store.js');
  await migrate();
  run(['--import', 'tsx', 'apps/api/server.ts']);
  run(['--import', 'tsx', 'apps/api/worker.ts']);
  if (dev) run(['node_modules/vite/bin/vite.js']);
  console.log(`Stria: http://localhost:${dev ? 4311 : config.port}`);
  const stop = () => {
    for (const c of children) c.kill('SIGTERM');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

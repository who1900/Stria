import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../apps/api/config.js';
const url = new URL(config.database);
if (url.hostname !== '127.0.0.1' || url.port !== '55432')
  throw new Error(
    'Embedded database is only for the default local endpoint. Start your configured PostgreSQL separately.',
  );
const directory = resolve('.stria/postgres');
const pg = new EmbeddedPostgres({
  databaseDir: directory,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  port: 55432,
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  postgresFlags: ['-h', '127.0.0.1'],
  onLog: () => {},
  onError: (m) => console.error(String(m).replaceAll(url.password, '[redacted]')),
});
if (!existsSync(resolve(directory, 'PG_VERSION'))) await pg.initialise();
await pg.start();
const client = pg.getPgClient();
await client.connect();
if (!(await client.query("SELECT 1 FROM pg_database WHERE datname='stria'")).rowCount)
  await client.query(
    "CREATE DATABASE stria TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'",
  );
await client.end();
console.log('PostgreSQL ready on 127.0.0.1:55432');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, async () => {
    await pg.stop();
    process.exit(0);
  });
setInterval(() => {}, 60000);

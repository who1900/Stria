import { PgBoss } from 'pg-boss';
import { config } from './config.js';
export const boss = new PgBoss({ connectionString: config.database });
boss.on('error', (e) => console.error('Queue error:', e.message));
export async function startQueue() {
  await boss.start();
  for (const [name, expireInSeconds] of [
    ['trace', 1800],
    ['export', 3600],
  ] as const) {
    const options = { retryLimit: 2, retryDelay: 5, heartbeatSeconds: 30, expireInSeconds };
    await boss.createQueue(name, options);
    await boss.updateQueue(name, options);
  }
}

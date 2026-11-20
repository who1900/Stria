import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  curatedWarnings,
  type WarningIndex,
  warningStatus,
} from '../../packages/core/address-warnings.js';

const file = new URL('../../data/reputation.json.gz', import.meta.url);
type Feed = { revision: string; url?: string; rows: WarningIndex };
let stamp = -1;
let rows: WarningIndex = {};
let info: {
  checkedAt: string;
  addresses: number;
  phishingWallets: { confirmed: number; reported: number; research: number };
  feeds: { source: string; revision: string; url: string; addresses: number }[];
};
let refreshError: string | null = null;
function reload() {
  const modified = statSync(file).mtimeMs;
  if (modified === stamp) return;
  const doc = JSON.parse(gunzipSync(readFileSync(file)).toString()) as {
    checkedAt: string;
    feeds: Record<string, Feed>;
  };
  const next: WarningIndex = Object.assign(Object.create(null), curatedWarnings);
  for (const feed of Object.values(doc.feeds))
    for (const [address, refs] of Object.entries(feed.rows)) {
      next[address] = [...(next[address] ?? []), ...refs];
    }
  const order = Object.keys(warningStatus);
  for (const refs of Object.values(next))
    refs.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const phishingWallets = { confirmed: 0, reported: 0, research: 0 };
  for (const refs of Object.values(next)) {
    const statuses = refs.filter((ref) => ref.subject === 'phishing-wallet').map((ref) => ref.status);
    if (statuses.includes('confirmed')) phishingWallets.confirmed++;
    else if (statuses.includes('research')) phishingWallets.research++;
    else if (statuses.includes('reported')) phishingWallets.reported++;
  }
  info = {
    phishingWallets,
    checkedAt: doc.checkedAt,
    addresses: Object.keys(next).length,
    feeds: Object.entries(doc.feeds).map(([source, f]) => ({
      source,
      url: f.url ?? `https://github.com/${source}/tree/${f.revision}`,
      revision: f.revision,
      addresses: Object.keys(f.rows).length,
    })),
  };
  rows = next;
  stamp = modified;
}
export function reputationInfo() {
  reload();
  return { ...info, refreshError };
}
export function matchedWarnings(addresses: Iterable<string>): WarningIndex {
  reload();
  const matches: WarningIndex = {};
  for (const address of addresses) if (rows[address]) matches[address] = rows[address];
  return matches;
}
export function scheduleReputationRefresh() {
  let running = false;
  const tick = () => {
    if (running || Date.now() - Date.parse(reputationInfo().checkedAt) < 86400000) return;
    running = true;
    execFile(
      'python',
      [fileURLToPath(new URL('../../scripts/sync-reputation.py', import.meta.url))],
      { windowsHide: true, timeout: 15 * 60_000 },
      (error) => {
        running = false;
        refreshError = error ? 'Refresh failed; the previous snapshot is in use.' : null;
        if (error) console.error('Reputation refresh failed:', error.message);
      },
    );
  };
  tick();
  return setInterval(tick, 3600000).unref();
}

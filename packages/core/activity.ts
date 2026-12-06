export const actions = [
  'visit',
  'interact',
  'time',
  'create',
  'import',
  'open',
  'trace',
  'reverse',
  'resume',
  'funding',
  'connect',
  'note',
  'export',
  'share',
  'market',
  'save',
  'history',
  'client',
  'network',
  'job',
] as const;
export type Action = (typeof actions)[number];
export function feature(path: string, method: string): Action | undefined {
  const p = path.split('?')[0];
  if (method === 'GET') {
    if (/^\/traces\/[^/]+(?:\/opening)?$/.test(p)) return 'open';
    if (/\/(market-replay|token-market)$/.test(p)) return 'market';
    return;
  }
  if (method === 'PATCH' && /^\/traces\/[^/]+$/.test(p)) return 'save';
  if (method !== 'POST') return;
  if (p === '/traces') return 'create';
  if (p === '/import') return 'import';
  if (p.endsWith('/connections/history')) return 'connect';
  if (p.endsWith('/resume')) return 'resume';
  if (!p.startsWith('/traces/')) return;
  return new Map<string, Action>([
    ['expand', 'trace'],
    ['reverse-step', 'reverse'],
    ['asset-sources', 'reverse'],
    ['funding', 'funding'],
    ['comments', 'note'],
    ['export', 'export'],
    ['share', 'share'],
    ['older-wallet-activity', 'history'],
  ]).get(p.split('/').pop()!);
}

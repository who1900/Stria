import { track } from './activity';
import { feature } from '../../../packages/core/activity';
export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('content-type'))
    headers.set('content-type', 'application/json');
  const action = feature(path, options.method ?? 'GET');
  const r = await fetch('/api' + path, {
    ...options,
    headers,
  }).catch((e) => {
    if (e.name !== 'AbortError') track(action ?? 'network', 1);
    throw e;
  });
  if (!r.ok) {
    if (action || r.status >= 500 || r.status === 429) track(action ?? 'network', r.status);
    const data = await r.json().catch(() => null);
    const reason = typeof data?.error === 'string' ? data.error.trim() : '';
    throw Object.assign(
      new Error(['HTTP ' + r.status, reason || r.statusText].filter(Boolean).join(' · ')),
      { status: r.status },
    );
  }
  const result = await r.json();
  if (action) track(action);
  return result;
}
export const post = <T = any>(path: string, data: unknown = {}) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data) });

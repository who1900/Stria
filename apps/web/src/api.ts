export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('content-type'))
    headers.set('content-type', 'application/json');
  const r = await fetch('/api' + path, {
    ...options,
    headers,
  });
  if (!r.ok) {
    const data = await r.json().catch(() => null);
    const reason = typeof data?.error === 'string' ? data.error.trim() : '';
    throw Object.assign(
      new Error(['HTTP ' + r.status, reason || r.statusText].filter(Boolean).join(' · ')),
      { status: r.status },
    );
  }
  return r.json();
}
export const post = <T = any>(path: string, data: unknown = {}) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data) });

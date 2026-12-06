import type { Action } from '../../../packages/core/activity';
let enabled = false,
  last = 0,
  tick = 0,
  active = false;
let pending: { action: Action; status: number; seconds: number }[] = [];
let timer: number | undefined;
function flush() {
  clearTimeout(timer);
  timer = undefined;
  if (document.cookie.split('; ').includes('stria_no_stats=1')) {
    pending = [];
    return;
  }
  if (!pending.length) return;
  const events = pending.splice(0, 40);
  const body = JSON.stringify({
    events,
    automated: !!navigator.webdriver,
    source: document.referrer ? source(document.referrer) : 'direct',
  });
  void fetch('/api/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Stria-Activity': '1' },
    body,
    keepalive: true,
  }).catch(() => {});
  if (pending.length) timer = window.setTimeout(flush, 500);
}
function source(url: string) {
  try {
    const u = new URL(url);
    return u.origin === location.origin ? 'internal' : u.hostname;
  } catch {
    return 'direct';
  }
}
export function track(action: Action, status = 0, seconds = 0) {
  if (!enabled) return;
  pending.push({ action, status, seconds });
  timer ??= window.setTimeout(flush, 700);
}
export function startActivity() {
  if (enabled || location.pathname.startsWith('/render')) return;
  if (new URLSearchParams(location.search).get('stria_test') === '1')
    document.cookie = 'stria_test=1; Path=/; SameSite=Strict; Max-Age=31536000';
  enabled = true;
  track('visit');
  flush();
  function count() {
    const now = Date.now(),
      seconds = Math.floor((Math.min(now, last + 60000) - tick) / 1000);
    if (active && seconds > 0) track('time', 0, Math.min(seconds, 60));
    tick = now;
  }
  function touch(e: Event) {
    if (!e.isTrusted || document.hidden) return;
    const now = Date.now();
    if (!active || now - last > 60000) {
      count();
      active = true;
      track('interact');
    }
    last = now;
  }
  for (const key of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
    window.addEventListener(key, touch, { capture: true, passive: true });
  window.setInterval(count, 20000);
  document.addEventListener('visibilitychange', () => {
    count();
    if (document.hidden) {
      active = false;
      flush();
    }
  });
  window.addEventListener('pagehide', () => {
    count();
    flush();
  });
  window.addEventListener('error', () => track('client', 1));
  window.addEventListener('unhandledrejection', () => track('client', 1));
}

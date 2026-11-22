import { chromium, request } from 'playwright';
import { resolve } from 'node:path';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { config } from '../apps/api/config.js';
process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.stria/browsers');
const baseURL = `http://127.0.0.1:${config.port}`;
const reports = resolve('.stria/verification');
await mkdir(reports, { recursive: true });
const out = await mkdtemp(resolve(reports, 'smoke-'));
const guest = await request.newContext({ baseURL });
assert.equal((await guest.get('/api/traces')).status(), 401);
assert.equal(
  (
    await guest.post('/api/session', { headers: { origin: 'https://attacker.invalid' }, data: {} })
  ).status(),
  403,
);
const browser = await chromium.launch({ headless: true }),
  context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 960 } }),
  page = await context.newPage(),
  errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
const api = context.request;
const send = async (method: 'post' | 'patch' | 'get' | 'delete', url: string, data?: any) => {
  const res = await api[method](url, data ? { data } : {});
  assert.ok(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`);
  return res.json();
};
try {
  await send('post', '/api/session', { password: config.password });
  await page.goto('/');
  await page.getByRole('heading', { name: 'New investigation' }).waitFor();
  await page.screenshot({ path: resolve(out, 'home.png') });
  const raw = JSON.parse(await readFile('tests/fixtures/debridge-dln.json', 'utf8'));
  await page
    .getByLabel('Solana wallet address or transaction signature')
    .fill(raw.transaction.signatures[0]);
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/traces') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Start investigation' }).click();
  const response = await created;
  assert.ok(response.ok());
  let s = await response.json();
  const e = s.transactions
    .flatMap((t: any) => t.events)
    .find(
      (e: any) =>
        e.kind === 'transfer' && e.asset.mint === 'So11111111111111111111111111111111111111112',
    );
  assert.ok(e);
  const choice = s.transactions
    .flatMap((t: any) => t.events)
    .filter((e: any) => e.kind === 'transfer')
    .findIndex((x: any) => x.id === e.id);
  await page.locator('.origin-list button').nth(choice).click();
  await page.getByRole('button', { name: 'Set origin' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  const wallet = page.locator('.wallet-node:not(.protocol-node)').first();
  const address = await wallet.locator('.station-name').getAttribute('title');
  assert.ok(address);
  await wallet.locator('.station').click();
  await page.locator('.inspector').getByTitle(address, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByLabel('Investigation title').fill('Mainnet verification В· swap to bridge');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/traces/' + s.id) && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save investigation', exact: true }).click();
  assert.ok((await saved).ok());
  s = (await send('get', '/api/traces/' + s.id)).snapshot;
  assert.equal(s.rootEventId, e.id);
  assert.equal(s.rootAmount, e.amount);
  const opening = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/traces/' + s.id + '/opening',
  );
  await page.goto('/?trace=' + s.id);
  const openingCase = await (await opening).json();
  assert.equal(openingCase.id, s.id);
  assert.equal(openingCase.revision, s.revision);
  assert.ok(
    openingCase.movements.some(
      (m: { id: string; amount: string }) => m.id === e.id && m.amount === e.amount,
    ),
    'The opening preview must preserve the selected transfer and its units',
  );
  await page.locator('.wallet-node').first().waitFor();
  assert.equal(await page.getByLabel('Investigation title').inputValue(), s.title);
  await page.getByRole('button', { name: 'Edit map', exact: true }).click();
  const node = page.locator('.react-flow__node').first(),
    before = await node.getAttribute('style'),
    box = await node.locator('.station').boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y - 38, { steps: 8 });
  await page.mouse.up();
  assert.notEqual(await node.getAttribute('style'), before, 'Node drag must change its position');
  await page.getByRole('button', { name: 'Finish editing', exact: true }).click();
  await page.getByRole('button', { name: 'Play replay', exact: true }).click();
  await page.getByRole('button', { name: 'Pause replay', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Pause replay', exact: true }).click();
  await page.getByLabel('Replay step').fill('3');
  if (await page.getByRole('button', { name: 'Close inspector' }).count())
    await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.screenshot({ path: resolve(out, 'investigation.png') });
  const originalTheme = await page.locator('html').getAttribute('data-theme');
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  assert.equal(
    await page.locator('html').getAttribute('data-theme'),
    originalTheme === 'light' ? 'dark' : 'light',
  );
  await page.screenshot({
    path: resolve(out, originalTheme === 'light' ? 'dark.png' : 'light.png'),
  });
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), originalTheme);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(out, 'mobile.png') });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'Mobile horizontal overflow',
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  const share = await send('post', '/api/traces/' + s.id + '/share');
  assert.equal((await guest.get('/api/public/' + share.token)).status(), 200);
  const conflict = await api.patch('/api/traces/' + s.id, {
    data: { revision: 1, title: 'stale' },
  });
  assert.equal(conflict.status(), 409);
  const revision = s.revision;
  s = await send('patch', '/api/traces/' + s.id, { revision: s.revision, model: 'FIFO' });
  const shared = await (await guest.get('/api/public/' + share.token)).json();
  assert.equal(shared.snapshot.revision, revision);
  assert.equal(shared.snapshot.model, 'LIFO');
  const preview = await guest.get('/api/public/' + share.token + '/preview');
  assert.equal(preview.status(), 200);
  await writeFile(resolve(out, 'opengraph.png'), await preview.body());
  await send('delete', '/api/shares/' + share.token);
  assert.equal((await guest.get('/api/public/' + share.token)).status(), 404);
  const exports: any[] = [];
  for (const format of ['png', 'mp4', 'webm', 'gif']) {
    const job = await send('post', '/api/traces/' + s.id + '/export', {
      format,
      duration: 2,
      fps: 5,
      width: 960,
      height: 540,
    });
    let state: any;
    for (let i = 0; i < 90; i++) {
      const rows = await send('get', '/api/traces/' + s.id + '/jobs');
      state = rows.find((j: any) => j.id === job.id);
      if (['completed', 'failed', 'cancelled'].includes(state.state)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(state.state, 'completed', state.error ?? 'Export timed out');
    const file = await api.get('/api/artifacts/' + state.artifact);
    assert.ok(file.ok());
    const dest = resolve(out, 'replay.' + format);
    await writeFile(dest, await file.body());
    if (format !== 'png')
      await new Promise<void>((res, rej) => {
        const child = spawn(config.ffmpeg, ['-v', 'error', '-i', dest, '-f', 'null', '-'], {
          windowsHide: true,
        });
        let err = '';
        child.stderr.on('data', (b) => (err += b));
        child.on('error', rej);
        child.on('exit', (code) =>
          code === 0 ? res() : rej(new Error('Invalid exported video: ' + err)),
        );
      });
    exports.push({ format, bytes: (await file.body()).length, revision: s.revision });
    console.log('Verified export:', format);
  }
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, 'smoke-report.json'),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        traceId: s.id,
        exports,
        browserErrors: errors,
        checks: [
          'private access',
          'origin rejection',
          'real signature load',
          'selected account inspector',
          'saved revision preview and selected transfer amount',
          'graph render',
          'themes',
          'mobile width',
          'immutable share revision',
          'optimistic conflict',
          'preview',
          'revoke',
          'four export formats decoded',
        ],
      },
      null,
      2,
    ),
  );
  console.log('Smoke passed:', baseURL + '/?trace=' + s.id, out);
} finally {
  await browser.close();
  await guest.dispose();
}

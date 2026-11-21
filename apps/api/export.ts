import { chromium } from 'playwright';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db, getTrace, updateJob, uid } from './store.js';
import type { Snapshot } from '../../packages/core/types.js';
process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.stria/browsers');
async function browserPage(renderToken: string, width: number, height: number) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const origin = new URL(process.env.RENDER_URL ?? `http://127.0.0.1:${config.port}`).origin;
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      return u.origin === origin ? route.continue() : route.abort();
    });
    await page.goto(`${origin}/render/${renderToken}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(
      () =>
        typeof (window as any).striaSeek === 'function' ||
        !!document.querySelector('.render-stage > p')?.textContent,
      {},
      { timeout: 180000 },
    );
    const failure = await page.locator('.render-stage > p').allTextContents();
    if (failure.length) throw new Error('Render failed: ' + failure.join(' '));
    return { browser, page };
  } catch (e) {
    await browser.close();
    throw e;
  }
}
const pendingPreviews = new Map<string, Promise<Buffer>>();
export async function renderImage(s: Snapshot): Promise<Buffer> {
  const key = createHash('sha256')
      .update(s.id + ':' + s.revision)
      .digest('hex'),
    directory = resolve(config.data, 'previews'),
    file = join(directory, key + '.png');
  try {
    return await readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (pendingPreviews.has(key)) return pendingPreviews.get(key)!;
  if (pendingPreviews.size >= 2)
    throw Object.assign(new Error('Preview renderer is busy; retry shortly'), { statusCode: 429 });
  const task = (async () => {
    const bytes = await renderPreview(s);
    await mkdir(directory, { recursive: true });
    await writeFile(file, bytes);
    return bytes;
  })();
  pendingPreviews.set(key, task);
  try {
    return await task;
  } finally {
    pendingPreviews.delete(key);
  }
}
async function renderPreview(s: Snapshot) {
  const id = uid(),
    renderToken = randomBytes(32).toString('hex');
  await db.query(
    "INSERT INTO jobs(id,trace_id,kind,state,params) VALUES($1,$2,'preview','running',$3)",
    [id, s.id, JSON.stringify({ renderToken, revision: s.revision })],
  );
  let browser;
  try {
    const opened = await browserPage(renderToken, 1200, 630);
    browser = opened.browser;
    await opened.page.evaluate(() => (window as any).striaSeek(1));
    return await opened.page.screenshot({ type: 'png' });
  } finally {
    await browser?.close();
    await db.query('DELETE FROM jobs WHERE id=$1', [id]);
  }
}
export async function exportVideo(id: string) {
  const row = (await db.query('SELECT * FROM jobs WHERE id=$1', [id])).rows[0];
  if (!row) throw new Error('Export job not found');
  if (!['queued', 'running'].includes(row.state)) return;
  const existing = (await db.query('SELECT id FROM artifacts WHERE id=$1', [id])).rows[0];
  if (existing) {
    await db.query('UPDATE jobs SET artifact=$2 WHERE id=$1', [id, id]);
    await updateJob(id, 'completed', { phase: 'Export ready', progress: 100 });
    return;
  }
  const p = row.params,
    s = await getTrace(row.trace_id, p.revision),
    directory = resolve(config.data, 'exports'),
    temp = join(directory, id + '-frames');
  await mkdir(temp, { recursive: true });
  await updateJob(id, 'running', { phase: 'Preparing replay', progress: 0 });
  let browser;
  const cancelled = async () =>
    (await db.query('SELECT cancel FROM jobs WHERE id=$1', [id])).rows[0]?.cancel === true;
  try {
    const opened = await browserPage(p.renderToken, p.width, p.height);
    browser = opened.browser;
    const page = opened.page;
    const frames = p.format === 'png' ? 1 : Math.ceil(p.duration * p.fps);
    for (let i = 0; i < frames; i++) {
      if (await cancelled()) {
        await updateJob(id, 'cancelled', { phase: 'Export cancelled' });
        return;
      }
      await page.evaluate((t) => (window as any).striaSeek(t), frames === 1 ? 1 : i / (frames - 1));
      await page.screenshot({ path: join(temp, String(i).padStart(6, '0') + '.png'), type: 'png' });
      if (i % 5 === 0 || i === frames - 1)
        await updateJob(id, 'running', {
          phase: 'Rendering frames',
          progress: Math.round(((i + 1) / frames) * 90),
          frame: i + 1,
          frames,
        });
    }
    await browser.close();
    browser = undefined;
    const output = join(directory, `${id}.${p.format}`);
    if (p.format === 'png') await writeFile(output, await readFile(join(temp, '000000.png')));
    else {
      const args = [
        '-y',
        '-loglevel',
        'error',
        '-framerate',
        String(p.fps),
        '-i',
        join(temp, '%06d.png'),
      ];
      if (p.format === 'mp4')
        args.push(
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-vf',
          'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        );
      if (p.format === 'webm') args.push('-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0');
      if (p.format === 'gif')
        args.push('-filter_complex', 'split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse');
      args.push(output);
      await updateJob(id, 'running', { phase: 'Encoding video', progress: 95 });
      await new Promise<void>((res, rej) => {
        const child = spawn(config.ffmpeg, args, { windowsHide: true });
        let err = '';
        child.stderr.on('data', (b) => {
          err = (err + b).slice(-4000);
        });
        const timer = setTimeout(() => {
          child.kill();
          rej(new Error('Encoder timed out'));
        }, 180000);
        child.on('error', (e) => {
          clearTimeout(timer);
          rej(e);
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          code === 0 ? res() : rej(new Error('Video encoder failed: ' + err));
        });
      });
    }
    if (await cancelled()) {
      await rm(output, { force: true });
      await updateJob(id, 'cancelled', { phase: 'Export cancelled' });
      return;
    }
    const bytes = await readFile(output),
      mime = ({ mp4: 'video/mp4', webm: 'video/webm', gif: 'image/gif', png: 'image/png' } as any)[
        p.format
      ];
    await db.query(
      'INSERT INTO artifacts(id,trace_id,revision,path,mime,checksum) VALUES($1,$2,$3,$4,$5,$6)',
      [id, s.id, s.revision, output, mime, createHash('sha256').update(bytes).digest('hex')],
    );
    await db.query('UPDATE jobs SET artifact=$2 WHERE id=$1', [id, id]);
    await updateJob(id, 'completed', { phase: 'Export ready', progress: 100, bytes: bytes.length });
  } finally {
    await browser?.close();
    const resolved = resolve(temp);
    if (
      !resolved.startsWith(
        resolve(config.data, 'exports') + (process.platform === 'win32' ? '\\' : '/'),
      )
    )
      throw new Error('Invalid cleanup target');
    await rm(resolved, { recursive: true, force: true });
  }
}

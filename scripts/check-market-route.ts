// Opt-in mainnet replay. Creates one case and uses the configured providers.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import type { Snapshot } from '../packages/core/types.js';

const buy =
  'rCcnjtvvY8QejTmLz92wqv7URK6vucgTfEi5TWfnUJztPBnt9f3HfwTsKqpeVy7A45EgUZj33ruQP5twsCBjNa9';
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const card = page.getByRole('region', { name: 'Market Replay' });
  const stages = card.locator('[data-pool-stage]');
  async function inspect(index: number, pool: string, rate?: number) {
    await stages.nth(index).click();
    const link = card.locator('.mr-pool');
    assert.equal(await link.getAttribute('href'), 'https://solscan.io/account/' + pool);
    await card.locator('.mr-flow').waitFor();
    if (rate !== undefined) {
      const marker = card.locator('[data-execution-price]');
      assert.ok(
        Math.abs(Number(await marker.getAttribute('data-execution-price')) / rate - 1) < 1e-8,
      );
    } else {
      // An unindexed market may gain a chart later. The actual rate must always remain available.
      await card.locator('.mr-chart,[role=alert]').first().waitFor();
      assert.match(await card.locator('.mr-rate').innerText(), /per/);
    }
  }
  await page.goto(new URL('/?tx=' + buy, process.argv[2] ?? 'http://127.0.0.1:4310').href);
  await page.getByRole('button', { name: 'Start investigation' }).click();
  await page.getByRole('button', { name: 'Expand inspector' }).click();
  const url = page.url();
  async function reloadStage(index: number, pool: string) {
    const instruction = card.locator('.mr-venue a').filter({ hasText: /Instruction/ });
    const before = await instruction.getAttribute('href');
    assert.ok(before);
    await page.reload();
    await card.waitFor();
    assert.equal(page.url(), url);
    assert.equal(await stages.nth(index).getAttribute('aria-pressed'), 'true');
    assert.equal(
      await card.locator('.mr-pool').getAttribute('href'),
      'https://solscan.io/account/' + pool,
    );
    assert.equal(await instruction.getAttribute('href'), before);
    const expand = page.getByRole('button', { name: 'Expand inspector' });
    if (await expand.isVisible()) await expand.click();
  }
  const seen = new Map<string, string>();
  async function extend(name: string) {
    const response = page.waitForResponse((r) => r.url().endsWith('/market-outflows'));
    await card.getByRole('button', { name }).first().click();
    const r = await response;
    assert.equal(r.status(), 200);
    const s: Snapshot = await r.json();
    const hashes = new Map(s.transactions.map((t) => [t.signature, t.hash]));
    for (const [id, hash] of seen) assert.equal(hashes.get(id), hash);
    for (const [id, hash] of hashes) seen.set(id, hash);
    assert.equal(page.url(), url);
  }
  const pump = '6rMom5NQrbmUi3V7oWvVGx7f3HkepTTDu4SL9SmQPVLz';
  const bison = '8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo';
  await inspect(0, '7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm', 68.55001976655451);
  await inspect(1, '95zXFK4ZpEuZzkn9tVkyHqwQBs9Vi5mfW1678BekJLgZ', 68.51120400120357);
  await inspect(2, pump, 2.94677477841565e-7);
  await reloadStage(2, pump);
  assert.match(await card.locator('.mr-fees').innerText(), /0.124444468/);
  await extend('Check later transfers');
  const sale = card.locator('article').filter({ hasText: '420,367.874421 Jamu' }).first();
  await sale.waitFor();
  if ((await sale.innerText()).includes('unverified')) await extend('Check next 25 transactions');
  await sale.getByText(/unverified/).waitFor({ state: 'hidden' });
  assert.deepEqual(
    await sale.locator('dd').allTextContents(),
    Array(3).fill('420,367.874421 Jamu'),
  );
  await sale.locator('button').click();
  await inspect(0, pump, 2.4297881740055597e-7);
  await reloadStage(0, pump);
  await inspect(1, '2AXXcN6oN9bBT5owwmTH53C7QHUXvhLeu718Kqt8rvY2', 0.019020209527466195);
  await inspect(2, '96UbjyFmQY1JLpTvRujrkABxm1ft5hQvSVnv4JbagTMZ', 1.2995420014809533);
  await inspect(3, bison);
  await extend('Check later transfers');
  await card
    .locator('article')
    .filter({ hasText: '6.698766 USDC' })
    .first()
    .locator('button')
    .click();
  await inspect(0, bison);
  const curve = 'DTDYqQMFLrYfwg7EpqYEpa4CmDmTWr2pmqU3NQfLt5p1';
  await inspect(1, curve, 1.0736425218304327e-7);
  await reloadStage(1, curve);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  console.log('Verified nine stages across three mainnet swaps, receipt history and reload.');
} finally {
  await browser.close();
}

// Opt-in integration check. Creates a local investigation and uses live Helius
// and CoinGecko data. Run with npx tsx scripts/check-market-replay.ts.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import type { Snapshot } from '../packages/core/types.js';

const signature =
  '4PgXHFyKvtpNKBf3TqTnjQiAfusji2yZS7FXuwTJbd8WkkLoQm2vp2dQKT1Zf6iMJCXQsJ3ssg39gyiXNwsEAbkA';
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(90000);
  await page.goto('http://127.0.0.1:4310/?tx=' + signature);
  await page.getByRole('button', { name: 'Start investigation' }).click();
  const card = page.getByRole('region', { name: 'Market Replay' });
  await page.getByRole('button', { name: 'Expand inspector' }).click();
  const rate = await card.locator('[data-execution-price]').getAttribute('data-execution-price');
  assert.ok(Math.abs(Number(rate) - 68.60824670007594) < 1e-9);
  await card
    .getByRole('link', { name: 'Pool 58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2' })
    .waitFor();
  const load = async (name: string): Promise<Snapshot> => {
    const response = page.waitForResponse((r) => r.url().endsWith('/market-outflows'));
    await card.getByRole('button', { name }).click();
    const result = await response;
    assert.equal(result.status(), 200);
    return result.json();
  };
  const first = await load('Check later transfers');
  const payment = card.locator('article').filter({ hasText: '995.009902 USDC' });
  await payment.getByText(/unverified/).waitFor();
  const next = await load('Check next 25 transactions');
  assert.equal(first.id, next.id);
  const hashes = new Map(next.transactions.map((t) => [t.signature, t.hash]));
  for (const t of first.transactions) assert.equal(hashes.get(t.signature), t.hash);
  await page.reload();
  await payment.waitFor();
  assert.doesNotMatch(await payment.innerText(), /unverified/);
  assert.deepEqual(await payment.locator('dd').allTextContents(), [
    '521.472582 USDC',
    '0 USDC',
    '0.374265 USDC',
  ]);
  await payment.getByRole('button').click();
  await page.locator('[data-inspected-event^="2sMB7v7BkAV"]').waitFor();
  console.log('Verified pool, execution, coverage, saved evidence and payment.');
} finally {
  await browser.close();
}

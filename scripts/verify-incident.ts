import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { config } from '../apps/api/config.js';
import { normalize } from '../packages/core/normalize.js';
import { defaults } from '../packages/core/types.js';

process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.stria/browsers');
const browser = await chromium.launch();
try {
  const baseURL = 'http://127.0.0.1:' + config.port;
  const page = await browser.newPage({ baseURL, viewport: { width: 1280, height: 850 } });
  const api = page.context().request;
  assert.ok((await api.post('/api/session', { data: { password: config.password } })).ok());
  const load = (name: string) =>
    JSON.parse(readFileSync('tests/fixtures/web3-incident-' + name + '.json', 'utf8'));
  const registry = JSON.parse(readFileSync('data/registry.json', 'utf8'));
  for (const mode of ['inbound', 'dust']) {
    const transactions = mode === 'inbound' ? [load(mode), load('outbound')] : [load(mode)];
    const tx = normalize(transactions[0], registry.programs, registry.tips);
    const origin = tx.events.find(
      (e) =>
        e.kind === 'transfer' &&
        (mode === 'inbound' ||
          (e.amount === '1' && e.target === 'AdwfzBP9NJwTpfD55vGfQX8PJKJA5kSqN4DpysLCDGAU')),
    )!;
    const r = await api.post('/api/import', {
      data: {
        transactions,
        snapshot: {
          title:
            'web3.js incident · ' +
            (mode === 'inbound' ? 'direct payment and return' : 'one-lamport fan-out'),
          rootEventId: origin.id,
          rootAmount: origin.amount,
          model: 'LIFO',
          view: { ...defaults, theme: 'light', showContext: mode === 'dust' },
        },
      },
    });
    assert.ok(r.ok(), 'import ' + r.status());
    const s = await r.json();
    await page.goto('/?trace=' + s.id);
    await page.locator('.transfer-caption').waitFor();
    const slider = page.getByRole('slider', { name: 'Replay step' });
    await slider.press('Home');
    if (mode === 'inbound') {
      const info = page.locator('.transfer-caption .incident-transfer');
      await info.waitFor();
      assert.deepEqual(
        await info.locator('dd').allTextContents(),
        Array(3).fill('5.148194528 SOL'),
      );
      assert.equal(
        await info.getByRole('link').getAttribute('href'),
        'https://socket.dev/blog/supply-chain-attack-solana-web3-js-library',
      );
      await page.screenshot({ path: '.stria/verification/incident-direct.jpg' });
      await slider.press('End');
      assert.equal(await page.locator('.transfer-caption .incident-transfer').count(), 0);
    } else {
      const recipient = page
        .locator('.react-flow__node')
        .filter({ has: page.locator('.station-name[title="' + origin.target + '"]') });
      await recipient.waitFor();
      assert.equal(await recipient.locator('.incident-label').count(), 0);
      assert.equal(await page.locator('.incident-label').count(), 1);
    }
    console.log(mode, baseURL + '/?trace=' + s.id);
  }
  // Compute expectations from the two finalized RPC responses, without calling the trace engine.
  const mixed = JSON.parse(readFileSync('tests/fixtures/incident-mixed.json', 'utf8'));
  const [deposit, payment] = mixed;
  const incoming = deposit.transaction.message.instructions.find(
    (i: { parsed?: { type: string } }) => i.parsed?.type === 'transfer',
  ).parsed.info;
  const outgoing = payment.transaction.message.instructions[0].parsed.info;
  assert.equal(incoming.destination, outgoing.source);
  assert.equal(outgoing.destination, 'Htp9MGP8Tig923ZFY7Qf2zzbMUmYneFRAhSp7vSg4wxV');
  assert.equal(payment.transaction.message.accountKeys[0].pubkey, outgoing.source);
  const index = deposit.transaction.message.accountKeys.findIndex(
    (k: { pubkey: string }) => k.pubkey === outgoing.source,
  );
  const old = BigInt(deposit.meta.preBalances[index]),
    seed = BigInt(incoming.lamports);
  const spend = BigInt(outgoing.lamports),
    fee = BigInt(payment.meta.fee),
    balance = old + seed;
  assert.equal(BigInt(payment.meta.preBalances[0]), balance);
  assert.equal(BigInt(payment.meta.postBalances[0]), balance - spend - fee);
  assert.ok(old > fee && seed > fee && spend > seed && spend > old);
  const expected = [
    seed - fee,
    spend - (old - fee),
    ((seed - (seed * fee) / balance) * spend) / (balance - fee),
  ];
  assert.deepEqual(expected, [155981298610n, 155971308610n, 155971613603n]);
  const origin = normalize(deposit, registry.programs, registry.tips).events.find(
    (e) => e.kind === 'transfer',
  )!;
  const response = await api.post('/api/import', {
    data: {
      transactions: mixed,
      snapshot: {
        title: 'Slope · mixed SOL funding',
        rootEventId: origin.id,
        rootAmount: origin.amount,
        model: 'LIFO',
        view: { ...defaults, theme: 'light' },
      },
    },
  });
  assert.ok(response.ok(), 'mixed import ' + response.status());
  const saved = await response.json();
  await page.goto('/?trace=' + saved.id);
  await page.getByRole('slider', { name: 'Replay step' }).press('End');
  const card = page.locator('.transfer-caption .incident-transfer');
  await card.waitFor();
  assert.deepEqual(await card.locator('dt').allTextContents(), ['LIFO', 'FIFO', 'HAIRCUT']);
  const display = expected.map(
    (n) =>
      String(n / 1000000000n) +
      '.' +
      String(n % 1000000000n)
        .padStart(9, '0')
        .replace(/0+$/, '') +
      ' SOL',
  );
  assert.deepEqual(await card.locator('dd').allTextContents(), display);
  assert.equal(
    await card.getByRole('link', { name: /Beosin/ }).getAttribute('href'),
    'https://beosin.com/resources/beosin-detailed-analysis-of-solana-attack',
  );
  assert.match(
    await card.locator('.attribution-reason').innerText(),
    /history for G6ouG.*141913327 and 144280712/,
  );
  assert.match(await page.locator('.incident-label').innerText(), /Beosin/);
  await page.screenshot({ path: '.stria/verification/incident-mixed.jpg' });
  console.log('mixed', baseURL + '/?trace=' + saved.id, await card.locator('dd').allTextContents());
} finally {
  await browser.close();
}

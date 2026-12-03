import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { marketRoutes } from '../packages/core/market-route.js';
import { normalize } from '../packages/core/normalize.js';
import { isRfq } from '../packages/core/rfq.js';

const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const registry = read('data/registry.json');
const examples = read('tests/fixtures/rfq.json');
const bid = read('tests/fixtures/jupiter-settlement.json').find(
  (t: any) =>
    t.transaction.signatures[0] ===
    '2hB5obZJXe6PUCqvcMvif4VLsh3LC9PNnyZT22aXddu7ytuoKZTHKAmxxKWwXca1qJkPqHET7WWM3hSz6SraKHee',
);
const decode = (raw: any) => normalize(raw, registry.programs, registry.tips);

test('Jupiter RFQ v2 settles whole lots against the maker. The router fee is separate.', () => {
  const [route] = marketRoutes(decode(bid));
  assert.deepEqual(route.warnings, []);
  assert.equal(route.legs.length, 1);
  const { action, input, output } = route.legs[0];
  assert.equal(action.path, '2.0');
  assert.equal(action.poolSwap.pool, null);
  assert.deepEqual(action.poolSwap.settlement, {
    kind: 'rfq',
    address: 'GTQv6AUEn5bnJDiqXVmLz822DPAmcWktQxL9SDRYyrqu',
  });
  assert.equal(action.args.inputBudget, '29748379');
  assert.deepEqual([input.amount, output.amount], ['29742258', '112257507']);
  assert.deepEqual(
    route.inputs.map((e) => e.amount),
    ['29742258', '29778'],
  );
  assert.deepEqual(route.receipts, [output]);
  const [ask] = marketRoutes(decode(examples[3])).flatMap((r) =>
    r.legs.filter((l) => isRfq(l.action.program)),
  );
  assert.equal(ask.action.args.inputBudget, '207527290');
  assert.deepEqual([ask.input.amount, ask.output.amount], ['207451719', '26662554']);
});

test('Order Engine distinguishes actual SOL paid from temporary WSOL and refunded rent', () => {
  const [sale] = marketRoutes(decode(examples[0]));
  assert.equal(sale.legs[0].action.protocol, 'Jupiter RFQ v1');
  assert.deepEqual(
    sale.inputs.map((e) => e.amount),
    ['30000000'],
  );
  assert.deepEqual(
    sale.receipts.map((e) => [e.path, e.asset.mint, e.amount]),
    [['2.5', 'SOL', '445516558']],
  );
  const [buy] = marketRoutes(decode(examples[1]));
  assert.deepEqual(
    buy.inputs.map((e) => [e.asset.mint, e.amount]),
    [['SOL', '500000000']],
  );
  assert.deepEqual(
    buy.receipts.map((e) => e.amount),
    ['33629171'],
  );
  const [other] = marketRoutes(decode(examples[2]));
  assert.equal(other.legs[0].action.poolSwap.inferred, true);
  assert.equal(other.legs[0].action.poolSwap.pool, null);
  const broken = structuredClone(examples[0]);
  broken.transaction.message.instructions[2].accounts[11] =
    broken.transaction.message.instructions[2].accounts[0];
  assert.equal(marketRoutes(decode(broken)).length, 0);
});

test('RFQ rejects altered quote levels, maker, mints, authority and transfers outside the invocation', () => {
  for (const mismatch of ['quote', 'maker', 'signer', 'mint', 'authority', 'sibling']) {
    const t = structuredClone(bid);
    const [ix, , payment] = t.meta.innerInstructions[0].instructions;
    if (mismatch === 'quote') {
      const bytes = bs58.decode(ix.data);
      bytes[45] ^= 1;
      ix.data = bs58.encode(bytes);
    }
    if (mismatch === 'maker') ix.accounts[1] = ix.accounts[0];
    if (mismatch === 'signer')
      t.transaction.message.accountKeys.find((k: any) => k.pubkey === ix.accounts[1]).signer =
        false;
    if (mismatch === 'mint') ix.accounts[6] = ix.accounts[7];
    if (mismatch === 'authority') payment.parsed.info.authority = ix.accounts[0];
    if (mismatch === 'sibling') payment.stackHeight = ix.stackHeight;
    assert.equal(
      decode(t).actions.some((a) => isRfq(a.program) && a.poolSwap),
      false,
      mismatch,
    );
  }
});

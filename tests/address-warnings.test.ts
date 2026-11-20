import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressWarnings } from '../packages/core/address-warnings.js';

test('poisoning warnings match the documented lookalike only', () => {
  const fake = 'HJ7f9habMFyy1H8ZMMoQzHQ4vC48Z3ZPkTpawsfBrYEz';
  assert.equal(addressWarnings(fake)[0]?.title, 'Address poisoning');
  for (const clean of [
    fake.toLowerCase(),
    'HJ7fn4kcgekayxSSD5gEMp6d8tzgDQ4WoBvJsfsBrYEz',
    '9xTV94SRKfq3o5VHJYRyhTK5SWrUQLDja1eoKtHX3hLD',
  ])
    assert.deepEqual(addressWarnings(clean), []);
});

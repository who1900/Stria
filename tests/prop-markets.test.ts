import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bs58 from 'bs58';
import { normalize } from '../packages/core/normalize.js';
import { propVenues } from '../packages/core/prop-markets.js';

const reg = JSON.parse(readFileSync('data/registry.json', 'utf8'));
const fixtures = JSON.parse(readFileSync('tests/fixtures/venue-prop.json', 'utf8'));
function fills(raw: any) {
  const tx = normalize(raw, reg.programs, reg.tips);
  const amounts = new Map(tx.events.map((e) => [e.id, e.amount]));
  return tx.actions
    .filter((a) => propVenues.has(a.program) && a.poolSwap)
    .map((a) => {
      const f = a.poolSwap!;
      assert.equal(f.inferred, true);
      return [a.protocol, f.pool, amounts.get(f.input), amounts.get(f.output), f.fees?.length ?? 0];
    });
}

test('Observed markets use pair state, actual direction (including payout first) and separate fees', () => {
  assert.deepEqual(fixtures.flatMap(fills), [
    ['Scorch', 'FnhxUP3dcQbypCUmGWw55ijxPBxifPT558UQSCYDfcCU', '48240500', '709670000', 0],
    ['ZeroFi', 'CsioJDbZethDNdy6M6HV5ECeowF8zm7BFvTBcb7FZeCt', '346952', '48242851', 0],
    ['HumidiFi', '8WFduUYU7iX94E3ZMejpTXi5TadKh9j5qp5ez5uSBJwa', '66493406', '7521110', 0],
    ['ZeroFi', 'A59MtPWamLSFb4o6fLWprNAsmJbMSxQ3yKBoZcsXDCmk', '4152821', '66503055', 0],
    ['Deriverse', '8Wk2L1yDovBJifCN1o86X7g7pDcqLau39m6tEsJ9Sheh', '6140680', '89449034', 0],
    ['1DEX', 'DbuvwPuLvH8uy2B1sKuu18aCd2QpCvfZdfDtdRZztBd2', '2079560', '30296399', 2],
    ['Hadron', 'HceK1ayymRvvsges4jToufX5biuK7Nu2cmg8mSPzQ6q8', '27021', '10332742', 1],
  ]);
});

test('Reject inconsistent mint, authority, encoded input and gross fee evidence independently', () => {
  const raw = structuredClone(fixtures);
  const [a, b, c, d] = raw.map((t: any) => t.meta.innerInstructions[0].instructions);
  a[7].accounts[10] = a[7].accounts[12];
  b[1].parsed.info.authority = b[0].accounts[0];
  c[2].parsed.info.multisigAuthority = c[1].accounts[0];
  const bytes = bs58.decode(c[4].data);
  bytes[8] ^= 1;
  c[4].data = bs58.encode(bytes);
  d[6].parsed.info.amount = '2';
  assert.deepEqual(
    raw.map((t: any) => fills(t).map((f) => f[0])),
    [['Scorch'], ['ZeroFi'], [], []],
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { traffic } from '../apps/api/activity';
import { feature } from '../packages/core/activity';
test('activity separates automation, explicit tests and crawlers even with browser user agents', () => {
  const ua = 'Mozilla/5.0 (iPhone) Safari/604.1';
  assert.equal(traffic(ua, false, false), 'browser');
  for (const args of [
    [ua, true, false],
    [ua, false, true],
    [ua + ' HeadlessChrome', false, false],
  ] as const)
    assert.equal(traffic(args[0], args[1], args[2]), 'test');
  for (const bot of ['curl', 'node', ua + ' Googlebot', ua + ' CensysInspect'])
    assert.equal(traffic(bot, false, false), 'bot');
});
test('activity uses operation names only and skips polling', () => {
  assert.equal(feature('/traces/private/jobs', 'GET'), undefined);
  assert.equal(feature('/traces/private/expand', 'POST'), 'trace');
  assert.equal(feature('/traces/private/opening?revision=2', 'GET'), 'open');
  assert.equal(feature('/traces/private/connections/history', 'POST'), 'connect');
  assert.equal(feature('/traces/private/export', 'POST'), 'export');
  assert.equal(feature('/token-market?mint=private', 'GET'), 'market');
});
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { createHash } from 'node:crypto';
import { installActivity } from '../apps/api/activity';
import type pg from 'pg';
test('admin is separate from guest login, rejects raw telemetry and invalidates logout', async () => {
  const app = Fastify();
  await app.register(cookie);
  const db = { query: async () => ({ rows: [{ started: new Date() }] }) } as unknown as pg.Pool;
  await installActivity(app, db, true, createHash('sha256').update('test-password').digest('hex'));
  try {
    const url = '/api/admin/report';
    assert.equal((await app.inject({ url, cookies: { stria_session: 'guest' } })).statusCode, 401);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/admin/login',
          payload: { password: 'wrong' },
        })
      ).statusCode,
      401,
    );
    const login = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: 'test-password' },
    });
    const admin = login.cookies.find((x) => x.name === 'stria_admin')!;
    assert(admin.secure && admin.httpOnly);
    const cookies = { stria_admin: admin.value };
    assert.equal((await app.inject({ url, cookies })).statusCode, 200);
    await app.inject({ method: 'POST', url: '/api/admin/logout', cookies });
    assert.equal((await app.inject({ url, cookies })).statusCode, 401);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/activity',
          headers: { 'x-stria-activity': '1' },
          payload: {
            automated: false,
            source: 'direct',
            events: [{ action: 'note', seconds: 0, status: 0, text: 'private' }],
          },
        })
      ).statusCode,
      400,
    );
  } finally {
    await app.close();
  }
});

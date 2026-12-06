import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { actions } from '../../packages/core/activity.js';
import type pg from 'pg';
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const random = () => randomBytes(32).toString('hex');
const valid = (v?: string) => !!v && /^[a-f0-9]{64}$/.test(v);
export function traffic(ua: string, automated: boolean, test: boolean) {
  if (test || automated || /headless|playwright|puppeteer|selenium|phantomjs/i.test(ua))
    return 'test';
  if (
    !/Mozilla\//i.test(ua) ||
    /bot|spider|crawl|inspect|preview|monitor|lighthouse|slurp|scrapy|facebookexternalhit|uptime|scanner|yandeximages/i.test(
      ua,
    )
  )
    return 'bot';
  return 'browser';
}
const payload = z
  .object({
    automated: z.boolean(),
    source: z.string().max(253),
    events: z
      .array(
        z
          .object({
            action: z.enum(actions),
            status: z
              .number()
              .int()
              .refine((n) => n === 0 || n === 1 || (n >= 400 && n <= 599)),
            seconds: z.number().int().min(0).max(60),
          })
          .strict(),
      )
      .min(1)
      .max(40),
  })
  .strict();
export const reportSQL = `with ordered as (
 select *,min(at) filter(where action='interact') over(partition by visitor) as first_touch,
 lag(at) over(partition by visitor order by at,id) as prev
 from activity where category='browser' and visitor not in (select visitor from activity_hidden)
), grouped as (
 select *,sum((prev is null or at-prev>interval '30 minutes')::int) over(partition by visitor order by at,id) as visit from ordered
), visits as (
 select visitor,visit,min(at) as started,max(at) as ended,min(first_touch) as first_touch,
 bool_or(action='interact') as engaged,(array_agg(source order by at,id))[1] as source,
 (array_agg(device order by at,id))[1] as device,sum(seconds)::int as seconds,
 json_agg(json_build_array(action,status) order by at,id) filter(where action not in ('visit','interact','time')) as events
 from grouped group by visitor,visit
) select *,to_char(started at time zone 'Asia/Qyzylorda','YYYY-MM-DD') as day,
 (first_touch < started) as returning from visits where started >= $1 order by ended desc`;
export async function installActivity(
  app: FastifyInstance,
  db: pg.Pool,
  secure: boolean,
  passwordHash = process.env.STRIA_ADMIN_HASH,
) {
  await db.query(`create table if not exists activity(id bigserial primary key,at timestamptz not null default now(),visitor text not null,category text not null,device text not null,source text not null,action text not null,status int not null,seconds int not null);
 create index if not exists activity_visit on activity(visitor,at,id);
 create table if not exists activity_hidden(visitor text primary key,reason text not null);
 create table if not exists activity_archive(day date primary key, maps int not null, workspaces int not null);
 create table if not exists activity_start(started timestamptz default now(),singleton boolean primary key default true);
 insert into activity_start default values on conflict do nothing;`);
  const prune = () =>
    db
      .query("delete from activity where at<now()-interval '180 days'")
      .catch(() => app.log.warn('Activity retention failed'));
  void prune();
  const cleanup = setInterval(prune, 86400000);
  cleanup.unref();
  app.addHook('onClose', async () => {
    clearInterval(cleanup);
  });
  const sessions = new Map<string, number>();
  const cookie = { secure, httpOnly: true, sameSite: 'strict' as const };
  const visitor = (req: FastifyRequest) =>
    valid(req.cookies.stria_visitor) ? req.cookies.stria_visitor! : random();
  app.addHook('onSend', async (req, reply, body) => {
    if (
      req.method === 'GET' &&
      String(reply.getHeader('content-type')).startsWith('text/html') &&
      req.cookies.stria_no_stats !== '1' &&
      req.headers['sec-gpc'] !== '1' &&
      !valid(req.cookies.stria_visitor) &&
      !req.url.startsWith('/render/')
    ) {
      reply.setCookie('stria_visitor', random(), { ...cookie, path: '/', maxAge: 15552000 });
    }
    return body;
  });
  const denied = (statusCode = 401) => Object.assign(new Error('Access denied'), { statusCode });
  app.post(
    '/api/activity',
    { bodyLimit: 8192, config: { rateLimit: { max: 60, timeWindow: 60000 } } },
    async (req, reply) => {
      if (req.headers['x-stria-activity'] !== '1') throw denied(403);
      if (req.cookies.stria_no_stats === '1' || req.headers['sec-gpc'] === '1')
        return reply.code(204).send();
      const data = payload.safeParse(req.body);
      if (!data.success) return reply.code(400).send();
      const { source, automated, events } = data.data;
      const ua = req.headers['user-agent'] ?? '';
      const category = traffic(
        ua,
        automated,
        req.cookies.stria_test === '1' || req.headers['x-stria-test'] === '1',
      );
      const id = visitor(req);
      if (!req.cookies.stria_visitor || req.cookies.stria_visitor !== id)
        reply.setCookie('stria_visitor', id, { ...cookie, path: '/', maxAge: 15552000 });
      const device = /mobile|android|iphone|ipad/i.test(ua) ? 'mobile' : 'desktop';
      const origin =
        /^[a-z0-9.-]+$/i.test(source) && !/^\d+(\.\d+){3}$/.test(source)
          ? source.toLowerCase()
          : 'other';
      await db.query(
        'insert into activity(visitor,category,device,source,action,status,seconds) select $1,$2,$3,$4,* from unnest($5::text[],$6::int[],$7::int[])',
        [
          hash(id),
          category,
          device,
          origin,
          events.map((e) => e.action),
          events.map((e) => e.status),
          events.map((e) => (e.action === 'time' ? e.seconds : 0)),
        ],
      );
      return reply.code(204).send();
    },
  );
  const path = '/api/admin';
  app.post(
    path + '/login',
    { bodyLimit: 512, config: { rateLimit: { max: 6, timeWindow: 60000 } } },
    async (req, reply) => {
      const input = z.object({ password: z.string().max(256) }).safeParse(req.body);
      if (
        !valid(passwordHash) ||
        !input.success ||
        !timingSafeEqual(Buffer.from(hash(input.data.password)), Buffer.from(passwordHash!))
      )
        throw denied();
      const id = visitor(req);
      await db.query(
        "insert into activity_hidden values($1,'owner') on conflict(visitor) do update set reason='owner'",
        [hash(id)],
      );
      for (const [k, t] of sessions) if (t <= Date.now()) sessions.delete(k);
      const key = random();
      sessions.set(hash(key), Date.now() + 43200000);
      reply.setCookie('stria_visitor', id, { ...cookie, path: '/', maxAge: 15552000 });
      reply.setCookie('stria_admin', key, { ...cookie, path, maxAge: 43200 });
      return { ok: true };
    },
  );
  function auth(req: FastifyRequest) {
    const key = hash(req.cookies.stria_admin ?? '');
    if ((sessions.get(key) ?? 0) <= Date.now()) throw denied();
    return key;
  }
  app.post(path + '/logout', async (req, reply) => {
    sessions.delete(auth(req));
    reply.clearCookie('stria_admin', { path });
    return { ok: true };
  });
  app.post(path + '/exclude', { bodyLimit: 512 }, async (req) => {
    auth(req);
    const { id, hide } = z
      .object({ id: z.string().regex(/^[a-f0-9]{64}$/), hide: z.boolean() })
      .parse(req.body);
    await db.query(
      hide
        ? "insert into activity_hidden values($1,'manual') on conflict do nothing"
        : "delete from activity_hidden where visitor=$1 and reason='manual'",
      [id],
    );
    return { ok: true };
  });
  app.get(path + '/report', async (req) => {
    auth(req);
    const days = z.coerce
      .number()
      .int()
      .refine((n) => [1, 7, 30, 90, 180].includes(n))
      .parse((req.query as any).days ?? 7);
    const now = new Date(),
      today = new Date(now.getTime() + 18000000).toISOString().slice(0, 10);
    const since = new Date(Date.parse(today + 'T00:00:00+05:00') - (days - 1) * 86400000);
    const [visits, hidden, excluded, start, archive] = await Promise.all([
      db.query(reportSQL, [since]),
      db.query("select visitor from activity_hidden where reason='manual'"),
      db.query(
        `select case when category='browser' then reason else category end as reason,count(distinct visitor)::int as n from activity left join activity_hidden using(visitor) where at >= $1 and (category <> 'browser' or reason is not null) group by 1`,
        [since],
      ),
      db.query('select started from activity_start'),
      db.query('select day::text,maps,workspaces from activity_archive order by day desc'),
    ]);
    return {
      now,
      today,
      days,
      start: start.rows[0].started,
      archive: archive.rows,
      visits: visits.rows,
      hidden: hidden.rows,
      excluded: excluded.rows,
    };
  });
}

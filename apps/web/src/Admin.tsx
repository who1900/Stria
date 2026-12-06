import { ChevronRight, Sun, Moon, LogOut } from 'lucide-react';
import { Logo } from './Logo';
import { useState, useEffect, useRef } from 'react';
import './admin.css';
type Visit = {
  visitor: string;
  visit: string;
  day: string;
  started: string;
  ended: string;
  returning: boolean;
  engaged: boolean;
  device: string;
  source: string;
  seconds: number;
  events: [string, number][] | null;
};
type Report = {
  archive: { day: string; maps: number; workspaces: number }[];
  now: string;
  today: string;
  days: number;
  start: string;
  visits: Visit[];
  excluded: { reason: string; n: number }[];
  hidden: { visitor: string }[];
};
const names: Record<string, string> = {
  create: 'Create map',
  import: 'Import',
  open: 'Load map',
  trace: 'Auto-trace',
  resume: 'Resume task',
  reverse: 'Trace sources',
  funding: 'Look up funding',
  connect: 'Find connections',
  note: 'Add note',
  export: 'Request export',
  share: 'Create link',
  market: 'Load market data',
  save: 'Save changes',
  history: 'Load older activity',
  client: 'Interface error',
  network: 'API request',
  job: 'Background task',
  direct: 'Direct or unknown',
  internal: 'Within Stria',
  mobile: 'Mobile or tablet',
  desktop: 'Desktop',
  test: 'Automated tests',
  bot: 'Known bots',
  owner: 'Owner',
  manual: 'Manually excluded',
};
const label = (s: string) => (Object.hasOwn(names, s) ? names[s] : s);
const date = (s: string) =>
  new Date(s).toLocaleString('en-GB', {
    timeZone: 'Asia/Qyzylorda',
    day: '2-digit',
    month: 'short',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
const duration = (n: number) => (n < 60 ? n + 's' : Math.floor(n / 60) + 'm ' + (n % 60) + 's');
const unique = (v: Visit[]) => new Set(v.map((x) => x.visitor)).size;
function counts(values: string[]) {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}
const dayLabel = (d: string) =>
  new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const eventLabel = ([a, status]: [string, number]) =>
  label(a) + (status > 1 ? ' · HTTP ' + status : status ? ' · failed' : '');
function Bars({ title, values }: { title: string; values: string[] }) {
  const rows = counts(values);
  const row = ([k, n]: [string, number]) => (
    <div className="adRow" key={k}>
      <span>{k}</span>
      <i aria-hidden="true">
        <i style={{ width: (100 * n) / rows[0][1] + '%' }} />
      </i>
      <b>{n}</b>
    </div>
  );
  return (
    <div>
      <h2>{title}</h2>
      {rows.length ? rows.slice(0, 5).map(row) : <small>No events</small>}
      {rows.length > 5 && (
        <details>
          <summary>More ({rows.length - 5})</summary>
          {rows.slice(5).map(row)}
        </details>
      )}
    </div>
  );
}
function Trend({ daily }: { daily: [string, number][] }) {
  const [selected, pick] = useState<string>();
  const match = daily.findIndex(([d]) => d === selected);
  const index = match < 0 ? daily.length - 1 : match;
  const [day, n] = daily[index],
    max = Math.max(1, ...daily.map((x) => x[1]));
  const inspect = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    pick(
      daily[
        Math.max(
          0,
          Math.min(daily.length - 1, Math.floor(((e.clientX - r.left) / r.width) * daily.length)),
        )
      ][0],
    );
  };
  return (
    <div className="adTrend">
      <div className="adTop">
        <h2>Daily active browsers</h2>
        <output>
          {dayLabel(day)} · {n}
        </output>
      </div>
      <div
        className="adPlot"
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') pick(undefined);
        }}
      >
        {daily.map(([d, count], i) => (
          <div key={d} className={i === index ? 'chosen' : ''}>
            <i style={{ height: (count / max) * 100 + '%' }} />
            {daily.length <= 10 && count > 0 && (
              <span style={{ bottom: (count / max) * 100 + '%' }}>{count}</span>
            )}
          </div>
        ))}
        <input
          type="range"
          aria-label="Inspect daily active browsers"
          min={0}
          max={daily.length - 1}
          value={index}
          aria-valuetext={dayLabel(day) + ', ' + n + ' active browsers'}
          onChange={(e) => pick(daily[Number(e.target.value)][0])}
        />
      </div>
      <div className="adTop">
        <small>{dayLabel(daily[0][0])}</small>
        {daily.length > 1 && <small>{dayLabel(daily.at(-1)![0])}</small>}
      </div>
      <details>
        <summary>Daily totals</summary>
        {daily
          .slice()
          .reverse()
          .map(([d, count]) => (
            <div className="adPair" key={d}>
              {d}
              <b>{count}</b>
            </div>
          ))}
      </details>
    </div>
  );
}
async function request(path: string, body?: unknown) {
  const r = await fetch(
    '/api/admin/' + path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  if (!r.ok) throw Error(String(r.status));
  return r.json();
}
export function Admin() {
  const [data, set] = useState<Report | null>(),
    [days, period] = useState(7),
    [busy, submitting] = useState(false),
    [error, warn] = useState(''),
    [limit, more] = useState(20);
  const [theme, setTheme] = useState(
    () =>
      localStorage.getItem('stria-theme') ||
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const seq = useRef(0);
  function fail(e: unknown) {
    const code = (e as Error).message;
    if (code === '401') {
      set(null);
      warn('');
      return;
    }
    warn(
      code === '429'
        ? 'Too many requests. Try again in a minute.'
        : 'Could not connect to Stria. Please try again.',
    );
  }
  async function load() {
    const n = ++seq.current;
    try {
      const d = await request('report?days=' + days);
      if (seq.current === n) {
        set(d);
        warn('');
      }
    } catch (e) {
      if (seq.current === n) fail(e);
    }
  }
  useEffect(() => {
    document.title = data ? 'Analytics · Stria' : 'Sign in · Stria';
    document.documentElement.lang = 'en';
    void load();
    const t = setInterval(() => {
      if (!document.hidden && data) void load();
    }, 30000);
    return () => {
      clearInterval(t);
      seq.current++;
    };
  }, [days, !!data]);
  async function exclude(id: string, hide: boolean) {
    try {
      await request('exclude', { id, hide });
      await load();
    } catch (e) {
      fail(e);
    }
  }
  if (!data)
    return (
      <div className="ad adLogin">
        <form
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const password = new FormData(e.currentTarget).get('password');
            if (!password) {
              warn('Enter your password.');
              return;
            }
            seq.current++;
            submitting(true);
            warn('');
            try {
              await request('login', { password });
              await load();
            } catch (e) {
              fail(e);
              if ((e as Error).message === '401') warn('Incorrect password.');
            } finally {
              submitting(false);
            }
          }}
        >
          <h1>
            <Logo />
            Stria
          </h1>
          <label>
            Password
            <input
              autoComplete="current-password"
              name="password"
              type="password"
              required
              onChange={() => warn('')}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
    );
  const v = data.visits.filter((x) => x.engaged),
    events = v.flatMap((x) => x.events ?? []),
    good = events.filter((e) => !e[1]).map((e) => e[0]),
    errors = events.filter((e) => e[1]).map(([a, s]) => label(a) + (s > 1 ? ' · HTTP ' + s : ''));
  const ended = v.filter((x) => Date.parse(data.now) - Date.parse(x.ended) > 1800000);
  const first = Math.max(
    Date.parse(data.today) - (data.days - 1) * 86400000,
    Date.parse(new Date(Date.parse(data.start) + 18000000).toISOString().slice(0, 10)),
  );
  const byDay = new Map<string, Set<string>>();
  for (const x of v) {
    if (!byDay.has(x.day)) byDay.set(x.day, new Set());
    byDay.get(x.day)!.add(x.visitor);
  }
  const daily = Array.from(
    { length: 1 + (Date.parse(data.today) - first) / 86400000 },
    (_, i): [string, number] => {
      const d = new Date(first + i * 86400000).toISOString().slice(0, 10);
      return [d, byDay.get(d)?.size ?? 0];
    },
  );
  const toggle = theme === 'dark' ? 'light' : 'dark';
  return (
    <div className="ad adReport">
      <div className="adBar">
        <a className="brand" href="/" aria-label="Stria home">
          <Logo />
          Stria
        </a>
        <span className="top-divider" />
        <span className="product-name">Analytics</span>
        <button
          className="adTheme"
          aria-label={'Switch to ' + toggle + ' mode'}
          title={'Switch to ' + toggle + ' mode'}
          onClick={() => {
            localStorage.setItem('stria-theme', toggle);
            setTheme(toggle);
          }}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button
          onClick={async () => {
            try {
              await request('logout', {});
              seq.current++;
              warn('');
              set(null);
            } catch (e) {
              fail(e);
            }
          }}
        >
          <LogOut size={16} />
          Sign out
        </button>
      </div>
      <div className="adBody">
        <div className="adTop">
          <h1>Activity</h1>
          <select
            aria-label="Date range"
            value={days}
            onChange={(e) => {
              period(Number(e.target.value));
              more(20);
            }}
          >
            {[1, 7, 30, 90, 180].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Today' : 'Last ' + n + ' days'}
              </option>
            ))}
          </select>
        </div>
        <small>Updated {date(data.now)} · UTC+5</small>
        {error && <p role="alert">{error}</p>}
        <div className="adStats">
          {[
            ['Active browsers', unique(v)],
            ['Returning', unique(v.filter((x) => x.returning))],
            ['Visits', v.length],
            ['New maps', good.filter((x) => x === 'create').length],
            [
              'Avg. active time',
              v.length
                ? duration(Math.round(v.reduce((a, x) => a + x.seconds, 0) / v.length))
                : '—',
            ],
            ['Errors', errors.length],
          ].map(([name, n]) => (
            <div key={name}>
              <small>{name}</small>
              <b>{n}</b>
            </div>
          ))}
        </div>
        {v.length ? (
          <>
            {daily.length > 1 && <Trend daily={daily} />}
            <div className="adGrid">
              <Bars title="Actions" values={good.map(label)} />
              <Bars title="Traffic sources" values={v.map((x) => label(x.source))} />
              <Bars title="Devices" values={v.map((x) => label(x.device))} />
              <Bars
                title="Last action in completed visits"
                values={ended.map((x) => {
                  const last = x.events?.at(-1);
                  return last ? eventLabel(last) : 'No recorded action';
                })}
              />
              {errors.length > 0 && <Bars title="Errors" values={errors} />}
            </div>
            <h2>Recent visits</h2>
            {v.slice(0, limit).map((x) => (
              <details className="adVisit" key={x.visitor + x.visit}>
                <summary>
                  <ChevronRight size={15} />
                  <span>{date(x.started)}</span>
                  <code>{x.visitor.slice(0, 8)}</code>
                  <span>{label(x.device)}</span>
                  <b>{duration(x.seconds)}</b>
                </summary>
                <p>
                  {x.returning ? 'Returning' : 'First visit'} · {label(x.source)} · Last active{' '}
                  {date(x.ended)}
                </p>
                {x.events?.length ? (
                  <ol>
                    {x.events.map((e, i) => (
                      <li key={i}>{eventLabel(e)}</li>
                    ))}
                  </ol>
                ) : (
                  <p>No recorded actions.</p>
                )}
                <button onClick={() => exclude(x.visitor, true)}>
                  Exclude this browser for all dates
                </button>
              </details>
            ))}
            {v.length > limit && <button onClick={() => more(limit + 20)}>Show more visits</button>}
          </>
        ) : (
          <div className="adEmpty">
            <h2>No active visits in this period</h2>
            <small>
              Visits appear after someone interacts with Stria. Collection started{' '}
              {date(data.start)}.
            </small>
          </div>
        )}
        <div className="adFoot">
          <details>
            <summary>Excluded traffic</summary>
            <div className="adPair">
              Visits without interaction<b>{data.visits.length - v.length}</b>
            </div>
            <small>Excluded browsers by reason</small>
            {['test', 'bot', 'owner', 'manual'].map((k) => (
              <div className="adPair" key={k}>
                {label(k)}
                <b>{data.excluded.find((x) => x.reason === k)?.n ?? 0}</b>
              </div>
            ))}
            {data.hidden.map((x) => (
              <button key={x.visitor} onClick={() => exclude(x.visitor, false)}>
                Restore {x.visitor.slice(0, 8)}
              </button>
            ))}
          </details>
          {data.archive.length > 0 && (
            <details>
              <summary>Historical activity</summary>
              <p>
                Server logs before analytics began. These counts may include the owner and are
                excluded from the report.
              </p>
              {data.archive.map((x) => (
                <div className="adPair" key={x.day}>
                  {x.day}
                  <span>
                    {x.maps} {x.maps === 1 ? 'map' : 'maps'} · {x.workspaces}{' '}
                    {x.workspaces === 1 ? 'workspace' : 'workspaces'}
                  </span>
                </div>
              ))}
            </details>
          )}
          <details>
            <summary>How metrics work</summary>
            <p>
              Collection started {date(data.start)} (UTC+5). The report refreshes every 30 seconds.
              The chart starts on the first measured day in the selected period.
            </p>
            <p>
              A random cookie identifies each browser. One person may use several browsers. Active
              visits require a tap, click, keystroke or scroll. We exclude known bots, automated
              tests and owner browsers. Some automation may go undetected.
            </p>
            <p>
              A visit ends after 30 minutes without events and counts toward its start date.
              Returning browsers had an earlier active visit in the retained history. Active time
              counts up to one minute after input in a visible tab. The last recorded action cannot
              explain why someone left.
            </p>
            <p>
              Actions include successful requests, repeated loads and individual search steps. A
              submitted job may still fail. Imports are separate from new maps. Errors reflect what
              the browser observed. Blockers and closed tabs can leave gaps.
            </p>
            <p>
              We keep events for 180 days. Analytics omits wallet addresses, map contents, notes and
              full URLs. Traffic sources use the referring domain when available.
            </p>
          </details>
        </div>
      </div>
    </div>
  );
}

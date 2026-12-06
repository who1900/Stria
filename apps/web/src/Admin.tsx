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
  create: 'Новая карта',
  import: 'Импорт',
  open: 'Загрузка карты',
  trace: 'Автотрейсинг',
  resume: 'Продолжение задачи',
  reverse: 'Обратный поиск',
  funding: 'Источник средств',
  connect: 'Найти связь',
  note: 'Новая заметка',
  export: 'Запрос экспорта',
  share: 'Создание ссылки',
  market: 'Рыночные данные',
  save: 'Сохранение',
  history: 'Догрузка истории',
  client: 'Ошибка интерфейса',
  network: 'Запрос API',
  job: 'Фоновая задача',
  direct: 'Прямой / неизвестно',
  internal: 'Внутри Stria',
  mobile: 'Телефон / планшет',
  desktop: 'Компьютер',
  test: 'Автоматизация',
  bot: 'Боты',
  owner: 'Владелец',
  manual: 'Исключены вручную',
};
const label = (s: string) => (Object.hasOwn(names, s) ? names[s] : s);
const date = (s: string) =>
  new Date(s).toLocaleString('ru-RU', {
    timeZone: 'Asia/Qyzylorda',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
const duration = (n: number) => Math.floor(n / 60) + ' мин ' + (n % 60) + ' с';
const unique = (v: Visit[]) => new Set(v.map((x) => x.visitor)).size;
function counts(values: string[]) {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}
function Bars({ title, values }: { title: string; values: string[] }) {
  const rows = counts(values);
  return (
    <div className="adPanel">
      <h2>{title}</h2>
      {!rows.length && <small>Нет данных за период</small>}
      {rows.map(([k, n]) => (
        <div className="adRow" key={k}>
          <span>{label(k)}</span>
          <b>{n}</b>
          <i style={{ width: (100 * n) / rows[0][1] + '%' }} />
        </div>
      ))}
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
  const seq = useRef(0);
  function fail(e: unknown) {
    const code = (e as Error).message;
    if (code === '401') {
      set(null);
      warn('');
      return;
    }
    if (!data) {
      warn(
        code === '429'
          ? 'Too many attempts. Try again in a minute.'
          : 'Could not connect to Stria. Please try again.',
      );
      return;
    }
    warn(
      code === '429'
        ? 'Слишком много запросов. Повторите через минуту.'
        : 'Не удалось обновить данные. Проверьте соединение.',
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
    document.title = data ? 'Stria · Аналитика' : 'Sign in · Stria';
    document.documentElement.lang = data ? 'ru' : 'en';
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
  const daily = Array.from({ length: data.days }, (_, i) => {
    const day = new Date(Date.parse(data.today) - (data.days - 1 - i) * 86400000)
      .toISOString()
      .slice(0, 10);
    return [day, unique(v.filter((x) => x.day === day))] as const;
  });
  const max = Math.max(1, ...daily.map((x) => x[1]));
  return (
    <div className="ad">
      <div className="adTop">
        <strong>Stria / Аналитика</strong>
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
          Выйти
        </button>
      </div>
      <div className="adTop">
        <h1>Активность</h1>
        <select aria-label="Период" value={days} onChange={(e) => period(Number(e.target.value))}>
          {[1, 7, 30, 90, 180].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? 'Сегодня' : n + ' дней'}
            </option>
          ))}
        </select>
      </div>
      <small>
        UTC+5 · Обновлено {date(data.now)} · Сбор с {date(data.start)} · Обновление каждые 30 с
      </small>
      {error && <p role="alert">{error}</p>}
      <div className="adStats">
        {[
          ['Активные браузеры', unique(v)],
          ['Вернувшиеся', unique(v.filter((x) => x.returning))],
          ['Визиты', v.length],
          ['Новые карты', good.filter((x) => x === 'create').length],
          [
            'В среднем за визит',
            v.length ? duration(Math.round(v.reduce((a, x) => a + x.seconds, 0) / v.length)) : '—',
          ],
          ['Ошибки', errors.length],
        ].map(([name, n]) => (
          <div key={name}>
            <small>{name}</small>
            <b>{n}</b>
          </div>
        ))}
      </div>
      <div className="adPanel">
        <h2>Активные браузеры по дням</h2>
        {v.length ? (
          <>
            <div className="adDays">
              {daily.map(([d, n]) => (
                <div
                  key={d}
                  title={d + ' · ' + n}
                  style={{ height: Math.max(1, (n / max) * 100) + '%', opacity: n ? 1 : 0.25 }}
                >
                  <span>{data.days <= 14 && n > 0 ? n : ''}</span>
                </div>
              ))}
            </div>
            <div className="adTop">
              <small>{daily[0][0]}</small>
              <small>{data.today}</small>
            </div>
            <details>
              <summary>По дням</summary>
              {daily
                .filter((x) => x[1])
                .map(([d, n]) => (
                  <p key={d}>
                    {d} · {n}
                  </p>
                ))}
            </details>
          </>
        ) : (
          <p>Пока нет активных визитов за этот период.</p>
        )}
      </div>
      <div className="adGrid">
        <Bars title="Действия и запросы" values={good} />
        <Bars title="Источники визитов" values={v.map((x) => x.source)} />
        <Bars
          title="Последнее действие до ухода"
          values={ended.map((x) => {
            const last = x.events?.at(-1);
            return last
              ? label(last[0]) + (last[1] > 1 ? ' · HTTP ' + last[1] : '')
              : 'Без действий с картой';
          })}
        />
        <Bars title="Ошибки по операциям" values={errors} />
        <Bars title="Устройства по визитам" values={v.map((x) => x.device)} />
        <div className="adPanel">
          <h2>Вне основной статистики</h2>
          <small>Исключённые браузеры и пассивные визиты</small>
          <p>Визиты без взаимодействия · {data.visits.length - v.length}</p>
          {['test', 'bot', 'owner', 'manual'].map((k) => (
            <p key={k}>
              {label(k)} · {data.excluded.find((x) => x.reason === k)?.n ?? 0}
            </p>
          ))}
          {data.hidden.map((x) => (
            <button key={x.visitor} onClick={() => exclude(x.visitor, false)}>
              Вернуть {x.visitor.slice(0, 8)}
            </button>
          ))}
        </div>
      </div>
      <div className="adPanel">
        <h2>Последние визиты</h2>
        {v.slice(0, limit).map((x) => (
          <details key={x.visitor + x.visit}>
            <summary>
              {date(x.started)} · {x.visitor.slice(0, 8)} · {label(x.device)} ·{' '}
              {duration(x.seconds)}
            </summary>
            <p>
              {label(x.source)} · {x.returning ? 'Повторный' : 'Первый'} · Последняя активность{' '}
              {date(x.ended)}
            </p>
            <p>
              {x.events
                ?.map(([a, s]) => label(a) + (s > 1 ? ' (HTTP ' + s + ')' : s ? ' (сбой)' : ''))
                .join(' → ') || 'Без действий с картой'}
            </p>
            <button onClick={() => exclude(x.visitor, true)}>
              Исключить этот браузер за всё время
            </button>
          </details>
        ))}
        {v.length > limit && <button onClick={() => more(limit + 20)}>Ещё визиты</button>}
      </div>
      {data.archive.length > 0 && (
        <details>
          <summary>До запуска аналитики · архив журналов</summary>
          <p>
            Дни с созданием карт в обычных браузерах по доступным журналам сервера. Владелец мог
            попасть в эту выборку. Эти цифры не входят в показатели выше.
          </p>
          {data.archive.map((x) => (
            <p key={x.day}>
              {x.day} · Карт создано {x.maps} · Рабочих пространств {x.workspaces}
            </p>
          ))}
        </details>
      )}
      <details>
        <summary>Как считаются показатели</summary>
        <p>
          Один браузер определяется случайной cookie. У человека может быть несколько браузеров.
          Учитывается ввод, касание или прокрутка. Известные боты, автоматизированные тесты и
          владелец исключены. Маскирующиеся боты возможны.
        </p>
        <p>
          После 30 минут без событий начинается новый визит. Визит относится к дню начала. Возврат
          означает ещё один активный визит в пределах сохранённой истории. Время учитывается в
          видимой вкладке до минуты после ввода. Последнее действие завершённого визита не объясняет
          причину ухода.
        </p>
        <p>
          Считаются успешные запросы интерфейса, включая повторные загрузки и отдельные шаги поиска.
          Запуск задачи не гарантирует завершения. Импорт учитывается отдельно. Ошибки отражают
          наблюдения браузера. Блокировщики и закрытие вкладки могут приводить к пропускам.
        </p>
        <p>
          Храним события 180 дней без адресов кошельков, содержимого карт, текста заметок и полных
          URL. Источник — домен перехода, если браузер его передал. До начала сбора сопоставимых
          данных нет.
        </p>
      </details>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { poolReference } from '../../api/pool-reference';
import { rate, units, type Fill } from '../../../packages/core/execution-price';
import { api } from './api';

type Rows = Awaited<ReturnType<typeof poolReference>>;
const clock = (s: number) => new Date(s * 1000).toISOString().slice(11, 19);
const fmt = (v: number) => v.toLocaleString('en-US', { maximumSignificantDigits: 9 });
const delta = (v: number, r: number) => (v >= r ? '+' : '') + ((v / r - 1) * 100).toFixed(4) + '%';
const tx = (id: string) => 'https://solscan.io/tx/' + id;
export function usePools(fill?: Fill) {
  const [rows, set] = useState<Rows>();
  const path = fill?.path,
    signature = fill?.signature,
    stage = fill?.stage;
  useEffect(() => {
    if (!path || !signature) return;
    const c = new AbortController();
    const prefix = location.pathname.startsWith('/share/')
      ? '/public/' + encodeURIComponent(location.pathname.split('/')[2])
      : '';
    api<Rows>(
      prefix +
        '/pool-reference?' +
        new URLSearchParams({ signature, path, stage: stage ? '1' : '0' }),
      { signal: c.signal },
    )
      .then((r) => {
        if (!c.signal.aborted) set(r);
      })
      .catch(() => {
        if (!c.signal.aborted) set([]);
      });
    return () => c.abort();
  }, [path, signature, stage]);
  return path ? rows : [];
}
export function covers(fill: Fill, rows: Rows) {
  return (
    !!rows.length &&
    rows.every((r) => r.from === fill.input.asset.mint && r.to === fill.output.asset.mint) &&
    rows.reduce((n, r) => n + BigInt(r.input), 0n) === BigInt(fill.input.amount) &&
    rows.reduce((n, r) => n + BigInt(r.output), 0n) === BigInt(fill.output.amount)
  );
}
// Apply each pool's output/input price to the actual input split before
// inverting the combined rate. Never average inverse prices or candle highs.
export function weighted(rows: Rows, values: number[], inverse: boolean) {
  const input = rows.reduce((n, r) => n + Number(r.input), 0);
  const output = rows.reduce((n, r, i) => n + Number(r.input) * values[i], 0);
  return inverse ? input / output : output / input;
}
export function PoolPanel({
  rows,
  fill,
  mint,
  time,
}: {
  rows: Rows;
  fill: Fill;
  mint: string;
  time: number;
}) {
  const [index, set] = useState(rows.length === 1 ? 0 : -1),
    [cursor, pick] = useState<number>();
  const single = rows[index],
    parts = single ? [single] : rows;
  const inverse = fill.output.asset.mint === mint,
    orient = (v: number) => (inverse ? 1 / v : v);
  const actual = single ? orient(single.price) : rate(fill, mint)!.value;
  const start = Math.floor(time / 60) * 60;
  const bars = parts[0].bars.flatMap((b) => {
    const matches = parts.map((r) => r.bars.find((c) => c.time === b.time));
    if (matches.some((c) => !c)) return [];
    return [
      {
        time: b.time,
        close: weighted(
          parts,
          matches.map((c) => c!.close),
          inverse,
        ),
        detail: single ? b : undefined,
      },
    ];
  });
  const ref = bars.filter((b) => b.time + 60 <= time).at(-1);
  const chosen = bars[cursor ?? -1] ?? ref;
  const last = parts.every((r) => r.latest)
    ? weighted(
        parts,
        parts.map((r) => r.latest!.price),
        inverse,
      )
    : undefined;
  const values = [
    actual,
    ...bars.flatMap((b) => (b.detail ? [orient(b.detail.high), orient(b.detail.low)] : [b.close])),
  ];
  const min = Math.min(...values),
    max = Math.max(...values),
    pad = Math.max((max - min) * 0.14, max * 1e-6);
  const left = Math.min(bars[0]?.time ?? start, start - 60),
    right = Math.max(start + 60, (bars.at(-1)?.time ?? start) + 60);
  const x = (t: number) => 8 + (252 * (t - left)) / (right - left),
    y = (v: number) => 128 - (110 * (v - min + pad)) / (max - min + 2 * pad);
  const width = Math.min(17, (x(left + 60) - 8) * 0.62);
  const title = single ? single.venue : 'Route';
  return (
    <div className="pool-panel">
      {rows.length > 1 && (
        <div className="pool-tabs">
          {['Route', ...rows.map((r) => r.venue)].map((v, i) => (
            <button
              key={i}
              aria-pressed={i - 1 === index}
              onClick={() => {
                set(i - 1);
                pick(undefined);
              }}
            >
              {v}
            </button>
          ))}
        </div>
      )}
      {single && (
        <div className="ec-heading">
          <a
            target="_blank"
            rel="noreferrer"
            href={'https://solscan.io/account/' + single.pool}
            title={single.pool}
          >
            {single.venue} · {single.pool.slice(0, 6)}…{single.pool.slice(-5)} ↗
          </a>
          <small>{single.source}</small>
        </div>
      )}
      {single && (
        <small>
          {units({ ...fill.input, amount: single.input })} {fill.input.asset.symbol} →{' '}
          {units({ ...fill.output, amount: single.output })} {fill.output.asset.symbol}
        </small>
      )}
      <div className="ec-heading">
        <b>{title} · 1 min</b>
        <b className="ec-fill">{fmt(actual)}</b>
      </div>
      {bars.length > 0 && (
        <svg
          className="ec-plot"
          viewBox="0 0 360 156"
          role="slider"
          tabIndex={0}
          aria-label={title + ' minute prices'}
          aria-valuemin={0}
          aria-valuemax={bars.length - 1}
          aria-valuenow={Math.max(0, bars.indexOf(chosen!))}
          aria-valuetext={chosen && clock(chosen.time) + ' ' + fmt(chosen.close)}
          onKeyDown={(e) => {
            const n = cursor ?? bars.indexOf(chosen!);
            const v = (
              { ArrowLeft: n - 1, ArrowRight: n + 1, Home: 0, End: bars.length - 1 } as Record<
                string,
                number
              >
            )[e.key];
            if (v !== undefined) {
              e.preventDefault();
              pick(Math.min(bars.length - 1, Math.max(0, v)));
            }
          }}
          onPointerDown={(e) => {
            const box = e.currentTarget.getBoundingClientRect(),
              px = ((e.clientX - box.left) * 360) / box.width;
            pick(
              bars.reduce(
                (best, b, i) =>
                  Math.abs(x(b.time + 60) - px) < Math.abs(x(bars[best].time + 60) - px) ? i : best,
                0,
              ),
            );
          }}
        >
          {[min, ...(min === max ? [] : [(min + max) / 2, max])].map((v) => (
            <g key={v}>
              <line x1="8" x2="260" y1={y(v)} y2={y(v)} stroke="var(--border)" />
              <text x="267" y={y(v) + 4}>
                {v.toPrecision(7)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const cx = x(b.time + 60),
              prev = bars[i - 1],
              d = b.detail;
            return (
              <g key={b.time} opacity={b.time >= start ? 0.42 : 1}>
                {d ? (
                  <g stroke="var(--accent)">
                    <line x1={cx} x2={cx} y1={y(orient(d.high))} y2={y(orient(d.low))} />
                    <rect
                      x={cx - width / 2}
                      width={width}
                      y={Math.min(y(orient(d.open)), y(b.close))}
                      height={Math.max(1, Math.abs(y(orient(d.open)) - y(b.close)))}
                      fill={b.close >= orient(d.open) ? 'var(--accent)' : 'var(--surface)'}
                    />
                  </g>
                ) : prev && prev.time + 60 === b.time ? (
                  <line
                    x1={x(prev.time + 60)}
                    y1={y(prev.close)}
                    x2={cx}
                    y2={y(b.close)}
                    stroke="var(--accent)"
                    strokeWidth="2"
                  />
                ) : null}
                <circle cx={cx} cy={y(b.close)} r={chosen === b ? 4 : 2} fill="var(--accent)" />
              </g>
            );
          })}
          <line
            x1={x(time)}
            x2={x(time)}
            y1="17"
            y2="132"
            stroke="var(--muted)"
            strokeDasharray="3 3"
          />
          <text x={Math.max(54, Math.min(215, x(time)))} y="12" textAnchor="middle">
            Swap · {clock(time)}
          </text>
          <circle
            data-fill={actual}
            cx={x(time)}
            cy={y(actual)}
            r="5"
            fill="var(--ec-trade)"
            stroke="var(--surface)"
          />
          <text x="8" y="149">
            {clock(left)}
          </text>
          <text x="135" y="149">
            UTC
          </text>
          <text x="260" y="149" textAnchor="end">
            {clock(right)}
          </text>
        </svg>
      )}
      <small className="ec-key">
        <span>● {single ? 'Pool close' : 'Weighted closes'}</span>
        <b>● Execution</b>
      </small>
      {chosen && (
        <small aria-live="polite">
          {clock(chosen.time)}–{clock(chosen.time + 60)} UTC · {fmt(chosen.close)}
          {chosen.time >= start ? ' · Excluded from comparison' : ''}
          {chosen.detail && (
            <>
              <br />
              Open {fmt(orient(chosen.detail.open))} · High{' '}
              {fmt(orient(inverse ? chosen.detail.low : chosen.detail.high))} · Low{' '}
              {fmt(orient(inverse ? chosen.detail.high : chosen.detail.low))}
              {chosen.detail.last && (
                <>
                  {' '}
                  ·{' '}
                  <a href={tx(chosen.detail.last.signature)} target="_blank" rel="noreferrer">
                    {chosen.detail.count} swaps · closing trade ↗
                  </a>
                </>
              )}
            </>
          )}
        </small>
      )}
      {ref ? (
        <div className="pool-stat">
          <span>
            Closed {clock(ref.time + 60)} UTC · {time - ref.time - 60}s earlier
            <strong>{fmt(ref.close)}</strong>
          </span>
          <b>{delta(actual, ref.close)}</b>
        </div>
      ) : (
        <small>No common completed minute. No pool deviation calculated.</small>
      )}
      {last && (
        <div className="pool-stat">
          <span>
            {single ? 'Last trade before swap' : 'Latest trades · weighted'}
            <strong>{fmt(last)}</strong>
          </span>
          <b>{delta(actual, last)}</b>
        </div>
      )}
      {parts.map((r) => (
        <small key={r.path}>
          {r.venue} · {r.source}
          {r.latest && (
            <>
              {' '}
              ·{' '}
              <a target="_blank" rel="noreferrer" href={tx(r.latest.signature)}>
                {clock(r.latest.time)} · {time - r.latest.time}s earlier ↗
              </a>
            </>
          )}
        </small>
      ))}
      <small>
        {!single && 'Weighted by input split. '}Differences compare executed trades, not guaranteed
        quotes or slippage.
      </small>
    </div>
  );
}

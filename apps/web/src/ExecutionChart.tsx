import { PoolPanel, usePools, covers } from './PoolPanel';
import { useEffect, useState } from 'react';
import type { Asset } from '../../../packages/core/types';
import { prices, rate, units, type Fill } from '../../../packages/core/execution-price';
import type { tokenMarket } from '../../api/token-market';
import { api } from './api';
type Data = Awaited<ReturnType<typeof tokenMarket>>;
export function marketURL(mint: string, time?: number | null) {
  const prefix = location.pathname.startsWith('/share/')
    ? '/public/' + encodeURIComponent(location.pathname.split('/')[2])
    : '';
  return prefix + '/token-market?mint=' + encodeURIComponent(mint) + (time ? '&at=' + time : '');
}
const fmt = (n: number, d = 8) => n.toLocaleString('en-US', { maximumSignificantDigits: d });
const stamp = (t: number) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
export function ExecutionChart({
  asset,
  time,
  fill,
  data,
}: {
  asset: Pick<Asset, 'mint' | 'symbol'>;
  time: number;
  fill?: Fill;
  data: Data;
}) {
  const pools = usePools(fill);
  const [general, showGeneral] = useState(false);
  const exact = fill && pools && covers(fill, pools);
  const trade = fill && rate(fill, asset.mint);
  const mint = trade?.other.mint;
  const [counter, setCounter] = useState<Data | null>(),
    [usd, setUsd] = useState(false),
    [cursor, select] = useState<number>();
  useEffect(() => {
    if (!mint) return;
    const c = new AbortController();
    api<Data>(marketURL(mint, time), { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) setCounter(v);
      })
      .catch(() => {
        if (!c.signal.aborted) setCounter(null);
      });
    return () => c.abort();
  }, [mint, time]);
  const pair = !!trade && !usd;
  const all = prices(data.series, pair ? (counter?.series ?? []) : undefined);
  const minutes = all.filter((p) => p.kind === 'minute' && Math.abs(p.time - time) <= 3600);
  const fine = minutes.some((p) => p.time <= time) && minutes.length >= 3;
  const points = fine ? minutes : all.filter((p) => p.kind === 'sample');
  if (!points.length && minutes.length) points.push(...minutes);
  const span = fine ? 3600 : 21600;
  const unit = pair ? trade!.other.symbol : 'USD';
  const reference = points.filter((p) => p.time <= time && time - p.time <= 7200).at(-1);
  const selected = cursor === undefined ? reference : points[cursor];
  const fillValue = pair ? trade!.value : undefined;
  const values = points.map((p) => p.price);
  if (fillValue) values.push(fillValue);
  const lo = Math.min(...values),
    hi = Math.max(...values),
    pad = Math.max((hi - lo) * 0.13, hi * 0.00001);
  const x = (t: number) => 8 + ((t - time + span) / (2 * span)) * 262;
  const y = (v: number) => 136 - (118 * (v - lo + pad)) / (hi - lo + 2 * pad);
  const gap = points[0]?.kind === 'minute' ? 180 : 5400;
  function inspect(svg: SVGSVGElement, clientX: number) {
    const box = svg.getBoundingClientRect(),
      px = ((clientX - box.left) * 360) / box.width;
    select(
      points.reduce(
        (best, p, i) => (Math.abs(x(p.time) - px) < Math.abs(x(points[best].time) - px) ? i : best),
        0,
      ),
    );
  }
  const loading = pair && counter === undefined;
  return (
    <section className="execution-chart" aria-label="Historical market chart">
      {trade && fill && (
        <>
          <div className="ec-heading">
            <h3>
              {fill.inferred ? 'Inferred stage' : fill.stage ? 'Swap stage' : 'Executed swap'}
            </h3>
            <a href={'https://solscan.io/tx/' + fill.signature} target="_blank" rel="noreferrer">
              {fill.venue} ↗
            </a>
          </div>
          <div className="ec-amounts">
            {units(fill.input)} {fill.input.asset.symbol} → {units(fill.output)}{' '}
            {fill.output.asset.symbol}
          </div>
          <div className="ec-fill">
            1 {asset.symbol} = {fmt(trade.value, 10)} {trade.other.symbol}
          </div>
        </>
      )}
      <div className="ec-heading">
        <b>
          {unit} per {asset.symbol}
        </b>
        {trade && (
          <div className="ec-toggle">
            {[false, true].map((v) => (
              <button
                key={String(v)}
                aria-pressed={usd === v && (v || !general)}
                onClick={() => {
                  showGeneral(false);
                  setUsd(v);
                  select(undefined);
                }}
              >
                {v ? 'USD' : exact ? 'Pools' : 'Pair'}
              </button>
            ))}
            {exact && (
              <button
                aria-pressed={general && !usd}
                onClick={() => {
                  setUsd(false);
                  showGeneral(true);
                  select(undefined);
                }}
              >
                Market
              </button>
            )}
          </div>
        )}
      </div>
      {pair && !exact && (
        <small>
          {pools === undefined
            ? 'Checking exact pools…'
            : pools.length
              ? 'Route cannot be combined directly. Open individual swap stages for pool prices.'
              : 'No exact pool match. Showing the broader token market.'}
        </small>
      )}
      {pair && pools === undefined ? null : pair && exact && !general ? (
        <PoolPanel rows={pools!} fill={fill!} mint={asset.mint} time={time} />
      ) : loading ? (
        <small>Matching market timestamps…</small>
      ) : !points.length ? (
        <small>
          {pair
            ? 'No matching quotes for this pair. Switch to USD for the token series.'
            : 'No chart data in this interval.'}
        </small>
      ) : (
        <>
          <svg
            className="ec-plot"
            viewBox="0 0 360 165"
            role="slider"
            tabIndex={0}
            aria-label={'Inspect historical quote · ' + unit + ' per ' + asset.symbol}
            aria-valuemin={0}
            aria-valuemax={points.length - 1}
            aria-valuenow={selected ? points.indexOf(selected) : 0}
            aria-valuetext={
              selected
                ? stamp(selected.time) + ' UTC · ' + fmt(selected.price) + ' ' + unit
                : 'Choose quote'
            }
            onKeyDown={(e) => {
              const i = selected ? points.indexOf(selected) : 0;
              const next = (
                {
                  ArrowLeft: i - 1,
                  ArrowDown: i - 1,
                  ArrowRight: i + 1,
                  ArrowUp: i + 1,
                  Home: 0,
                  End: points.length - 1,
                } as Record<string, number>
              )[e.key];
              if (next !== undefined) {
                e.preventDefault();
                select(Math.max(0, Math.min(points.length - 1, next)));
              }
            }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              inspect(e.currentTarget, e.clientX);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                inspect(e.currentTarget, e.clientX);
            }}
          >
            {Array.from(new Set([lo, (lo + hi) / 2, hi])).map((v) => (
              <g key={v}>
                <line x1="8" x2="270" y1={y(v)} y2={y(v)} stroke="var(--border)" />
                <text x="278" y={y(v) + 4}>
                  {fmt(v, 7)}
                </text>
              </g>
            ))}
            <line
              x1={x(time)}
              x2={x(time)}
              y1="16"
              y2="139"
              stroke="var(--muted)"
              strokeDasharray="3 3"
            />
            <text x={x(time)} y="11" textAnchor="middle">
              {fill ? 'Swap' : 'Transfer'} · {stamp(time).slice(11)}
            </text>
            {points.map((p, i) => {
              const prev = points[i - 1];
              return (
                <g key={i}>
                  {prev && p.time - prev.time <= gap && (
                    <line
                      x1={x(prev.time)}
                      x2={x(p.time)}
                      y1={y(prev.price)}
                      y2={y(p.price)}
                      stroke="var(--accent)"
                      strokeWidth="2"
                      strokeDasharray={p.time > time ? '4 4' : undefined}
                      opacity={p.time > time ? 0.62 : 1}
                    />
                  )}
                  <circle
                    cx={x(p.time)}
                    cy={y(p.price)}
                    r={p === selected ? 4 : fine ? 1 : 2.6}
                    fill="var(--accent)"
                  />
                </g>
              );
            })}
            {fillValue && (
              <circle
                data-fill={fillValue}
                cx={x(time)}
                cy={y(fillValue)}
                r="5.5"
                fill="var(--ec-trade)"
                stroke="var(--surface)"
                strokeWidth="2"
              />
            )}
            <text x="8" y="158">
              −{span / 3600}h
            </text>
            <text x={x(time)} y="158" textAnchor="middle">
              UTC
            </text>
            <text x="270" y="158" textAnchor="end">
              +{span / 3600}h
            </text>
          </svg>
          <small className="ec-key">
            <span>━ Market</span>
            {pair && <b>● Execution</b>}
            <span>┄ After transfer</span>
          </small>
          <small aria-live="polite">
            {selected
              ? stamp(selected.time) +
                ' UTC · ' +
                fmt(selected.price) +
                ' ' +
                unit +
                (selected.time > time ? ' · After transfer' : '')
              : 'No recent earlier quote'}
          </small>
          {pair && reference && (
            <small>
              <b>
                {trade!.value >= reference.price ? '+' : ''}
                {((trade!.value / reference.price - 1) * 100).toFixed(3)}%
              </b>{' '}
              vs {fmt(reference.price)} {unit} ·{' '}
              {time === reference.time
                ? 'at transfer'
                : (time - reference.time >= 60
                    ? Math.floor((time - reference.time) / 60) + ' min'
                    : Math.floor(time - reference.time) + ' s') + ' earlier'}
            </small>
          )}
          <small>
            {points[0].source} · {points[0].kind === 'minute' ? 'Minute closes' : 'Market samples'}
            {pair ? ' · Ratio of simultaneous USD quotes' : ''}
          </small>
        </>
      )}
    </section>
  );
}

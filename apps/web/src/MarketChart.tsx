import { useState } from 'react';
import type { MarketReplay } from '../../../packages/core/market-replay';

export const price = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 9 });
export const utc = (t: number) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
const clock = (t: number) => utc(t).slice(11, 16);

// The trade timestamp retains its position inside the minute. Missing minutes stay empty.
export function MarketChart({
  market,
  fill,
  time,
  base,
  quote,
}: {
  market: MarketReplay;
  fill: number;
  time: number;
  base: string;
  quote: string;
}) {
  const { candles, reference, intervalSeconds: interval } = market;
  const [hover, setHover] = useState<number>();
  const reconstructed = market.source === 'Solana · Helius';
  const center = Math.floor(time / interval) * interval;
  const start = center - (reconstructed ? 3 : 30) * interval,
    end = center + (reconstructed ? 1 : 31) * interval;
  const low = Math.min(fill, ...candles.map((c) => c.low)),
    high = Math.max(fill, ...candles.map((c) => c.high));
  const range = high - low || high * 0.002,
    mid = (high + low) / 2;
  const maxVolume = Math.max(0, ...candles.map((c) => c.volumeQuote));
  const x = (t: number) => 8 + ((t - start) / (end - start)) * 246;
  const y = (p: number) => 74 - ((p - mid) / range) * 98;
  const width = reconstructed ? 18 : 2.8;
  const atTrade = candles.findIndex((c) => c.time <= time && c.time + interval > time);
  const active = hover ?? (reconstructed ? candles.length - 1 : atTrade),
    candle = candles[active];
  const delta = reference ? (fill / reference.close - 1) * 100 : null;
  return (
    <>
      <div className="mr-rate">
        <strong>{price(fill)}</strong> {quote} per {base}
      </div>
      <div className="mr-key">
        <i />
        Execution · {utc(time)} UTC
      </div>
      <svg
        className="mr-chart"
        viewBox="0 0 320 195"
        role="group"
        aria-label={
          'Pool candles and volume. Execution ' + price(fill) + ' ' + quote + ' per ' + base
        }
      >
        {[mid + range / 2, mid, mid - range / 2].map((p) => (
          <g key={p}>
            <path d={'M8 ' + y(p) + 'H254'} stroke="var(--border)" />
            <text x="318" textAnchor="end" y={y(p) + 4} className="mr-axis">
              {Math.abs(p) >= 1e6 || Math.abs(p) < 0.001 ? p.toExponential(3) : p.toPrecision(6)}
            </text>
          </g>
        ))}
        {candles.map((c, i) => {
          const cx = x(c.time + interval / 2),
            color = c.close >= c.open ? 'var(--mr-up)' : 'var(--mr-down)';
          const height = maxVolume ? (c.volumeQuote / maxVolume) * 31 : 0;
          return (
            <g key={c.time} fill={color}>
              <path d={'M' + cx + ' ' + y(c.high) + 'V' + y(c.low)} stroke={color} />
              <rect
                x={cx - width / 2}
                width={width}
                y={Math.min(y(c.open), y(c.close))}
                height={Math.max(1, Math.abs(y(c.close) - y(c.open)))}
              />
              <rect
                x={cx - width / 2}
                width={width}
                y={173 - height}
                height={height}
                opacity={active === i ? 1 : 0.5}
              />
            </g>
          );
        })}
        {candle && (
          <path
            d={'M' + x(candle.time + interval / 2) + ' 8V173'}
            stroke="var(--muted)"
            opacity=".45"
          />
        )}
        <path
          d={'M' + x(time) + ' 7V173 M8 ' + y(fill) + 'H254'}
          stroke="var(--mr-fill)"
          strokeDasharray="3 3"
          opacity=".85"
        />
        <circle
          cx={x(time)}
          cy={y(fill)}
          r="5"
          fill="var(--mr-fill)"
          stroke="var(--surface)"
          strokeWidth="2"
          data-execution-price={fill}
        />
        {[start, center, end].map((t) => (
          <text
            key={t}
            x={x(t)}
            y="190"
            textAnchor={t === start ? 'start' : t === end ? 'end' : 'middle'}
          >
            {clock(t)}
          </text>
        ))}
        <rect
          x="0"
          y="4"
          width="320"
          height="174"
          fill="transparent"
          role="slider"
          tabIndex={0}
          aria-label="Explore pool candles"
          aria-valuemin={0}
          aria-valuemax={candles.length - 1}
          aria-valuenow={Math.max(0, active)}
          aria-valuetext={
            candle
              ? utc(candle.time) +
                ' UTC, close ' +
                price(candle.close) +
                ', volume ' +
                price(candle.volumeQuote)
              : 'No candle at execution'
          }
          onPointerMove={(e) => {
            if (e.pointerType === 'mouse') inspect(e.currentTarget, e.clientX);
          }}
          onPointerDown={(e) => inspect(e.currentTarget, e.clientX)}
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') setHover(undefined);
          }}
          onKeyDown={(e) => {
            const positions: Record<string, number> = {
              ArrowLeft: active - 1,
              ArrowRight: active + 1,
              Home: 0,
              End: candles.length - 1,
            };
            if (e.key === 'Escape') setHover(undefined);
            if (Object.hasOwn(positions, e.key)) {
              e.preventDefault();
              setHover(Math.max(0, Math.min(candles.length - 1, positions[e.key])));
            }
          }}
        />
      </svg>
      <div className="mr-bar">
        {candle ? (
          <>
            {utc(candle.time).slice(5, 16)} UTC · {interval / 60} min · Volume{' '}
            {price(candle.volumeQuote)} {quote}
            <br />
            Open {price(candle.open)} · Close {price(candle.close)}
            <br />
            Low {price(candle.low)} · High {price(candle.high)}
          </>
        ) : (
          'No candle for this minute. Select a recorded candle to inspect it.'
        )}
      </div>
      {reference && delta !== null ? (
        <div className="mr-compare">
          <strong>
            {delta > 0 ? '+' : ''}
            {delta.toLocaleString('en-US', { maximumSignificantDigits: 4 })}%
          </strong>{' '}
          vs last recorded close
          <br />
          {price(reference.close)} {quote} · candle closed {utc(reference.time + interval)} UTC
          {time - reference.time >= 2 * interval && (
            <p className="mr-warning">
              No more recent closed candle. This reference is{' '}
              {Math.floor((time - reference.time - interval) / 60)} min old.
            </p>
          )}
        </div>
      ) : (
        <p>No earlier closed candle in this window.</p>
      )}
      <div className="mr-credit">
        {reconstructed ? (
          'Rebuilt from Solana swaps via Helius'
        ) : (
          <>
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
              CoinGecko
            </a>
          </>
        )}{' '}
        ·{' '}
        <a target="_blank" rel="noreferrer" href={market.sourceUrl}>
          {market.source === 'GeckoTerminal' ? 'GeckoTerminal' : 'View pool'} ↗
        </a>
      </div>
    </>
  );
  function inspect(rect: SVGRectElement, clientX: number) {
    const box = rect.getBoundingClientRect(),
      pos = ((clientX - box.left) * 320) / box.width;
    let nearest = 0;
    for (let i = 1; i < candles.length; i++) {
      if (
        Math.abs(x(candles[i].time + interval / 2) - pos) <
        Math.abs(x(candles[nearest].time + interval / 2) - pos)
      )
        nearest = i;
    }
    setHover(nearest);
  }
}

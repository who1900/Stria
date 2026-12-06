import { ExecutionChart, marketURL } from './ExecutionChart';
import { execution, type Fill } from '../../../packages/core/execution-price';
import type { Event, NormalizedTransaction } from '../../../packages/core/types';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { X, Copy, Check } from 'lucide-react';
import type { Asset } from '../../../packages/core/types';
import type { tokenMarket } from '../../api/token-market';
import { conflictingTicker } from '../../../packages/core/token-symbol';
import { api } from './api';
import './token-market.css';

export type Identity = Pick<Asset, 'mint' | 'symbol' | 'gecko' | 'name'>;
export function tokenLogo(asset: Identity) {
  const image =
    asset.mint === 'SOL'
      ? 'https://coin-images.coingecko.com/coins/images/4128/small/solana.png?1718769756'
      : asset.gecko?.image;
  return image ? '/api/public/token-image?url=' + encodeURIComponent(image) : undefined;
}
type Selection = {
  event?: Event;
  fill?: Fill;
  asset: Identity;
  time?: number | null;
  group?: boolean;
};
type Data = Awaited<ReturnType<typeof tokenMarket>>;
const Open = createContext<(s: Selection) => void>(() => {});
export const useTokenMarket = () => useContext(Open);
export function TokenMarkets({
  children,
  transactions,
}: {
  children: ReactNode;
  transactions?: NormalizedTransaction[];
}) {
  const [selection, open] = useState<Selection | null>(null);
  const event = selection?.event;
  const tx =
    event && !selection?.group && !selection?.fill
      ? transactions?.find((t) => t.signature === event.signature)
      : undefined;
  const fill = selection?.fill ?? (tx && event ? execution(tx, event) : undefined);
  return (
    <Open.Provider value={open}>
      {children}
      {selection && <Card {...selection} fill={fill} close={() => open(null)} />}
    </Open.Provider>
  );
}
const utc = (t: number) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const usd = (v: number | null, compact = false) =>
  v === null
    ? 'Unavailable'
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        notation: compact ? 'compact' : 'standard',
        maximumSignificantDigits: compact ? 4 : 8,
      }).format(v);
function age(start: number, end: number) {
  const d = Math.floor((end - start) / 86400);
  if (d < 0) return 'Unknown';
  if (!d) return 'Under one day';
  const a = new Date(start * 1000),
    b = new Date(end * 1000);
  const months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    b.getUTCMonth() -
    a.getUTCMonth() -
    (b.getUTCDate() < a.getUTCDate() ? 1 : 0);
  if (months >= 12) return Math.floor(months / 12) + ' yr ' + (months % 12) + ' mo';
  return d.toLocaleString('en-US') + (d === 1 ? ' day' : ' days');
}
function Card({ asset: a, time, group, fill, close }: Selection & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, set] = useState<Data>(),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0),
    [copied, copy] = useState(false);
  const native = a.mint === 'SOL';
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    const c = new AbortController();
    fail('');
    api<Data>(marketURL(a.mint, time), { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) set(v);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [a.mint, time, attempt]);
  const now = data?.now,
    q = data?.quote,
    b = data?.origin;
  const link = now?.coin
    ? 'https://www.coingecko.com/en/coins/' + now.coin
    : 'https://www.geckoterminal.com/solana/tokens/' + encodeURIComponent(a.mint);
  return (
    <dialog
      ref={ref}
      className="token-market"
      aria-label={a.symbol + ' market'}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <article>
        <header>
          {tokenLogo(a) && !conflictingTicker(a.mint, a.symbol) && (
            <img
              alt=""
              width="38"
              height="38"
              src={tokenLogo(a)}
              onError={(e) => {
                e.currentTarget.hidden = true;
              }}
            />
          )}
          <div>
            <strong>{a.symbol}</strong>
            <small>{native ? 'Solana · Native asset' : a.name || 'Solana token'}</small>
          </div>
          <button aria-label="Close token market" onClick={close}>
            <X size={19} />
          </button>
        </header>
        {!native && (
          <button
            className="tm-mint"
            aria-label="Copy mint address"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(a.mint);
                copy(true);
              } catch {
                window.prompt('Copy mint address', a.mint);
              }
            }}
          >
            <code>{a.mint}</code>
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        )}
        {conflictingTicker(a.mint, a.symbol) && (
          <p className="ticker-warning">
            Different mint from canonical {a.symbol.toUpperCase()}. Check the address.
          </p>
        )}
        {error ? (
          <p role="alert">
            Market data could not load. <button onClick={() => retry(attempt + 1)}>Retry</button>
          </p>
        ) : !now ? (
          <p role="status">Loading market data…</p>
        ) : (
          <>
            {time && data && <ExecutionChart asset={a} time={time} fill={fill} data={data} />}
            <section className="tm-history">
              <h3>
                {group
                  ? 'Transfer price'
                  : fill
                    ? 'Broader USD market · separate reference'
                    : 'USD reference at transfer'}
              </h3>
              {time ? (
                <>
                  <small>{utc(time)}</small>
                  <strong>{q ? usd(q.price) : 'No recent quote'}</strong>
                  <small>
                    {q
                      ? q.source +
                        ' · ' +
                        (q.kind === 'minute' ? 'Last closed minute' : 'Market sample') +
                        ' · ' +
                        utc(q.time)
                      : 'No usable quote returned within the preceding two hours.'}
                  </small>
                  {q && (
                    <small>
                      Market reference ·{' '}
                      {time - q.time >= 60
                        ? Math.floor((time - q.time) / 60) + ' min'
                        : Math.floor(time - q.time) + ' s'}{' '}
                      before transfer. Execution price can differ.
                    </small>
                  )}
                </>
              ) : (
                <small>
                  {group
                    ? 'Select an individual transfer for its historical price.'
                    : 'Transaction time unavailable.'}
                </small>
              )}
            </section>
            <section>
              <h3>Market now</h3>
              <small>Fetched {utc(now.asOf)}</small>
              <dl>
                {(
                  [
                    ['Price', now.price],
                    ['Market cap', now.cap],
                    ...(now.cap === null && now.fdv !== null ? [['FDV', now.fdv] as const] : []),
                    [native ? 'WSOL liquidity' : 'Pool liquidity', now.liquidity],
                    ['Volume · 24h', now.volume],
                  ] as const
                ).map(([label, v]) => {
                  return (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd title={v === null ? undefined : usd(v)}>{usd(v, label !== 'Price')}</dd>
                    </div>
                  );
                })}
                <div>
                  <dt>
                    {native
                      ? 'Network age'
                      : b?.kind === 'observed'
                        ? 'Observed history'
                        : 'Token age'}
                  </dt>
                  <dd>{b ? age(b.time, now.asOf) : 'Unconfirmed'}</dd>
                </div>
              </dl>
              {b && (
                <small>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={
                      b.signature
                        ? 'https://solscan.io/tx/' + b.signature
                        : 'https://solana.com/news/june-newsletter'
                    }
                  >
                    {b.kind === 'mint'
                      ? 'Mint initialized'
                      : b.kind === 'launch'
                        ? 'Mainnet launch'
                        : 'First observed · creation unknown'}{' '}
                    · {utc(b.time).slice(0, 10)} ↗
                  </a>
                  {time && time >= b.time && b.kind !== 'observed'
                    ? ' · ' + age(b.time, time) + ' at transfer'
                    : ''}
                </small>
              )}
              <small>
                {native
                  ? 'Liquidity counts WSOL reserves in Solana pools. Other metrics cover native SOL globally.'
                  : 'Liquidity counts this token’s reserves in indexed Solana pools. Market cap may include other networks.'}
                {now.cap === null && now.fdv !== null ? ' FDV uses fully diluted supply.' : ''}
              </small>
            </section>
            <footer>
              <a href={link} target="_blank" rel="noreferrer">
                {now.coin ? 'CoinGecko' : 'GeckoTerminal'} ↗
              </a>
              <small>Data · {now.source}</small>
            </footer>
          </>
        )}
      </article>
    </dialog>
  );
}

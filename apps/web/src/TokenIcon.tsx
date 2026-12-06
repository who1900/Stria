import { conflictingTicker } from '../../../packages/core/token-symbol';
import type { Asset } from '../../../packages/core/types';
import { useState } from 'react';
import { useTokenMarket, tokenLogo, type Identity } from './TokenMarket';
export function TokenIcon({
  asset,
  event,
  fill,
  size = 16,
  time,
  group = false,
  fallback = false,
}: {
  asset: Identity;
  event?: import('../../../packages/core/types').Event;
  fill?: import('../../../packages/core/execution-price').Fill;
  size?: number;
  time?: number | null;
  group?: boolean;
  fallback?: boolean;
}) {
  const open = useTokenMarket();
  const [failed, setFailed] = useState('');
  const warning = conflictingTicker(asset.mint, asset.symbol);
  const image = tokenLogo(asset);
  const show = image && failed !== image;
  if (!warning && !show && !fallback) return null;
  const activate = () => open({ asset, time, group, event, fill });
  return (
    <span
      className="token-trigger nodrag nopan"
      role="button"
      tabIndex={0}
      aria-label={'View ' + asset.symbol + ' market'}
      title={'View market · ' + (asset.name || asset.symbol) + ' · ' + asset.mint}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        activate();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          activate();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {warning ? (
        <span className="ticker-warning">⚠ {asset.mint.slice(0, 4)}… </span>
      ) : show ? (
        <img
          className="token-icon"
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          draggable={false}
          src={image}
          onError={() => setFailed(image)}
        />
      ) : (
        <span aria-hidden="true">◈</span>
      )}
    </span>
  );
}
export function TokenSource({ asset: a }: { asset: Asset }) {
  const native = a.mint === 'SOL',
    g = a.gecko;
  const id = native ? 'solana' : g?.coinId;
  const coin = id && /^[a-z0-9_-]+$/i.test(id);
  const url = coin
    ? 'https://www.coingecko.com/en/coins/' + id
    : 'https://www.geckoterminal.com/solana/tokens/' + encodeURIComponent(a.mint);
  return (
    <section className="token-identity">
      <div>
        <strong>{native ? 'Solana' : a.name || a.symbol}</strong>
        {(native || g) && (
          <a href={url} target="_blank" rel="noreferrer">
            {coin ? 'CoinGecko' : 'GeckoTerminal'} ↗
          </a>
        )}
      </div>
      {conflictingTicker(a.mint, a.symbol) && (
        <small className="ticker-warning">
          This mint uses the ticker of another asset. Check the full address.
        </small>
      )}
      <small>
        {native
          ? 'Native SOL · No mint address'
          : (g?.source || a.symbolSource || 'Solana') +
            ' · ' +
            (g && g.symbol !== a.symbol ? 'Listed as ' + g.symbol + ' · ' : '') +
            'Mint address'}
      </small>
    </section>
  );
}

import { conflictingTicker } from '../../../packages/core/token-symbol';
import type { Asset } from '../../../packages/core/types';
type Identity = Pick<Asset, 'mint' | 'symbol' | 'gecko' | 'name'>;
export function TokenIcon({ asset, size = 16 }: { asset: Identity; size?: number }) {
  if (conflictingTicker(asset.mint, asset.symbol))
    return (
      <span
        className="ticker-warning"
        title={'Different mint from canonical ' + asset.symbol.toUpperCase() + ' · ' + asset.mint}
      >
        ⚠ {asset.mint.slice(0, 4)}…{' '}
      </span>
    );
  const image =
    asset.mint === 'SOL'
      ? 'https://coin-images.coingecko.com/coins/images/4128/small/solana.png?1718769756'
      : asset.gecko?.image;
  if (!image) return null;
  return (
    <img
      key={image}
      className="token-icon"
      alt=""
      title={
        asset.mint === 'SOL' ? 'Solana · SOL' : (asset.name || asset.symbol) + ' · ' + asset.mint
      }
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      src={'/api/public/token-image?url=' + encodeURIComponent(image)}
      onError={(e) => {
        e.currentTarget.hidden = true;
      }}
    />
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

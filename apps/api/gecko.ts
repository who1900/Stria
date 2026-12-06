import { config } from './config.js';
export function provider() {
  if (!config.coinGeckoKey)
    return {
      source: 'GeckoTerminal' as const,
      base: 'https://api.geckoterminal.com/api/v2',
      headers: new Headers(),
    };
  const plan = config.coinGeckoPlan;
  if (plan !== 'pro' && plan !== 'demo')
    throw Object.assign(new Error('Set COINGECKO_API_PLAN to pro or demo.'), { statusCode: 503 });
  return {
    source: 'CoinGecko' as const,
    base: 'https://' + (plan === 'pro' ? 'pro-api' : 'api') + '.coingecko.com/api/v3/onchain',
    headers: new Headers({ ['x-cg-' + plan + '-api-key']: config.coinGeckoKey }),
  };
}

import { WSOL } from './types.js';

// CoinGecko describes the SOL side of native bonding curves by the wrapped mint.
// Keep the original asset and units on every recorded movement.
export const marketMint = (mint: string) => (mint === 'SOL' ? WSOL : mint);

export interface MarketCandle {
  /** Opening time, in UNIX seconds. Prices and volume use the quote token. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeQuote: number;
}

export interface MarketReplay {
  pool: string;
  baseMint: string;
  quoteMint: string;
  source: 'CoinGecko' | 'GeckoTerminal' | 'Solana · Helius';
  sourceUrl: string;
  intervalSeconds: number;
  candles: MarketCandle[];
  reference?: { time: number; close: number };
  fetchedAt: number;
}

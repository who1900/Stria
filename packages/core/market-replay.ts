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
  source: 'CoinGecko' | 'GeckoTerminal';
  sourceUrl: string;
  intervalSeconds: number;
  candles: MarketCandle[];
  reference?: { time: number; close: number };
  fetchedAt: number;
}

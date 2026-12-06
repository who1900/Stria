import { WSOL } from './types.js';
const known = new Map([
  ['SOL', 'SOL'],
  [WSOL, 'WSOL'],
  ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC'],
  ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT'],
]);
export const canonicalSymbol = (mint: string) => known.get(mint);
export const missingSymbol = (mint: string) => 'Token · ' + mint.slice(0, 4) + '…' + mint.slice(-4);

export const conflictingTicker = (mint: string, symbol: string) => {
  const ticker = symbol.toUpperCase();
  return Array.from(known).some(([address, name]) => name === ticker && mint !== address);
};

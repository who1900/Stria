import bs58 from 'bs58';

export function parseSearch(input: string): { kind: 'wallet' | 'transaction'; value: string } {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (!['solscan.io', 'explorer.solana.com'].includes(url.hostname))
      throw new Error(
        'Use a Solana address, transaction signature, or a Solscan / Solana Explorer link.',
      );
    const match = url.pathname.match(/^\/(?:account|address|tx)\/([^/]+)\/?$/);
    if (!match) throw new Error('This explorer link does not point to an account or transaction.');
    const cluster = url.searchParams.get('cluster');
    if (cluster && cluster !== 'mainnet-beta')
      throw new Error('Stria currently supports Solana Mainnet only.');
    value = match[1];
  }
  let length = 0;
  try {
    length = bs58.decode(value).length;
  } catch {
    /* Explained below. */
  }
  if (length === 32) return { kind: 'wallet', value };
  if (length === 64) return { kind: 'transaction', value };
  throw new Error(
    'Enter a complete Solana public address (32–44 characters) or transaction signature. Ethereum addresses and shortened addresses are not supported.',
  );
}

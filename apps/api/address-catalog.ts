import { matchedWarnings } from './reputation.js';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Label, NormalizedTransaction, Snapshot } from '../../packages/core/types.js';

type Entry = [name: string, role: string, source: number, line: number];
interface Catalog {
  checked: string;
  sources: { url: string; sha256: string }[];
  rows: Record<string, Entry[]>;
}
const catalog: Catalog = JSON.parse(
  gunzipSync(readFileSync(new URL('../../data/address-catalog.json.gz', import.meta.url))).toString(
    'utf8',
  ),
);
const roles: Record<string, string> = {
  facilitator: 'Published fee payer',
  merchant: 'Listed x402 payee',
  pool: 'Exchange pool account',
  marketplace: 'NFT marketplace',
  cex: 'Exchange account',
  dex: 'Exchange program',
  defi: 'DeFi account',
  nft: 'NFT infrastructure',
  bridge: 'Bridge account',
  governance: 'Governance',
  infrastructure: 'Infrastructure',
  program: 'Program',
  application: 'Application',
  token: 'Token mint',
  staking: 'Staking',
  advisory: 'Historical security advisory',
  payment: 'Payment service',
};
const exchangeWallets: Record<string, string> = {
  B48kNVXs4YK4amkBCH2XokQiv1SeiVQGHDR17xDeKAAn: 'ChangeNOW hot wallet 1',
  '5ndLnEYqSFiA5yUFHo6LVZ1eWc6Rhh11K5CfJNkoHEPs': 'FixedFloat Exchange',
};
export const catalogSize =
  Object.keys(catalog.rows).length +
  Object.keys(exchangeWallets).filter((a) => !Object.hasOwn(catalog.rows, a)).length;
export function catalogLabels(address: string): Label[] {
  const labels: Label[] = Object.hasOwn(exchangeWallets, address)
    ? [
        {
          address,
          label: exchangeWallets[address],
          category: 'cex',
          catalogRole: 'Instant exchange wallet',
          source: 'https://solscan.io/account/' + address,
          updatedAt: '2026-11-19',
        },
      ]
    : [];
  if (!Object.hasOwn(catalog.rows, address)) return labels;
  return labels.concat(
    catalog.rows[address].map(([label, role, index, line]): Label => {
      const url = catalog.sources[index].url;
      const listing = new URL(url);
      if (role === 'merchant') {
        listing.searchParams.delete('offset');
        listing.searchParams.set('payTo', address);
      }
      const source =
        role === 'merchant'
          ? listing.href
          : url === 'https://api.mainnet-beta.solana.com'
            ? 'https://explorer.solana.com/address/' + address
            : url.replace(
                /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\//,
                'https://github.com/$1/blob/',
              ) + (line ? '#L' + line : '');
      return {
        address,
        label,
        category:
          role === 'cex'
            ? 'cex'
            : role === 'dex' || role === 'program'
              ? 'program'
              : role === 'bridge'
                ? 'bridge'
                : 'wallet',
        catalogRole: roles[role],
        source,
        updatedAt: catalog.checked,
      };
    }),
  );
}
export function transactionAddresses(txs: NormalizedTransaction[]) {
  const addresses = new Set<string>();
  for (const tx of txs) {
    for (const b of tx.balances) {
      addresses.add(b.account);
      if (b.owner) addresses.add(b.owner);
      addresses.add(b.asset.mint);
    }
    for (const e of tx.events) {
      for (const a of [e.source, e.target, e.sourceOwner, e.targetOwner, e.program, e.asset.mint])
        if (a) addresses.add(a);
    }
    for (const a of tx.instructionPrograms ?? []) addresses.add(a);
    for (const a of tx.actions) addresses.add(a.program);
  }
  return addresses;
}
export function transactionLabels(txs: NormalizedTransaction[]) {
  return [...transactionAddresses(txs)].flatMap(catalogLabels);
}
export function withCatalog(s: Snapshot): Snapshot {
  const labels = new Map<string, Label>();
  for (const { references: _previous, ...label } of s.labels) {
    if (!label.catalogRole) labels.set(label.address, label);
  }
  const addresses = transactionAddresses(s.transactions);
  for (const l of [...addresses].flatMap(catalogLabels)) {
    const first = labels.get(l.address);
    if (!first) labels.set(l.address, l);
    else if (first.source !== l.source || first.label !== l.label) {
      const ref = { label: l.label, role: l.catalogRole!, source: l.source };
      if (!first.references?.some((r) => r.label === ref.label && r.source === ref.source))
        first.references = [...(first.references ?? []), ref];
    }
  }
  return {
    ...s,
    addressWarnings: matchedWarnings(addresses),
    labels: [...labels.values()],
  };
}

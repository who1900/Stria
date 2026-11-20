import research from '../../data/phishing-research.json' with { type: 'json' };

export const warningStatus = {
  confirmed: 'Confirmed scam',
  reported: 'Complaint',
  research: 'Research finding',
  blocklist: 'Provider blocklist',
} as const;
export interface AddressWarning {
  subject?: 'phishing-wallet';
  status: keyof typeof warningStatus;
  title: string;
  publisher: string;
  source: string;
}
const warnings = new Map<string, AddressWarning[]>();
function add(
  address: string,
  status: AddressWarning['status'],
  title: string,
  publisher: string,
  source: string,
) {
  const records = warnings.get(address) ?? [];
  records.push({ status, title, publisher, source });
  warnings.set(address, records);
}
for (const address of [
  'HJ7f9habMFyy1H8ZMMoQzHQ4vC48Z3ZPkTpawsfBrYEz',
  '8SnDSTuTzYmBs69W39iaoGyGVjHjeuRjgegH7BEMGNKH',
])
  add(
    address,
    'confirmed',
    'Address poisoning',
    'Bitquery',
    'https://www.bitquery.io/investigations/address-poisoning-solana',
  );
for (const address of [
  '9tAViia54YAaL9gv92hBu8K4QGRBKbytCQ9TYsJ6F6or',
  'GACpXND1SSfTSQMmqGuFvGwXB3jGEYBDRGNzmLfTYwSP',
])
  add(
    address,
    'confirmed',
    'Flagged as known scam',
    'Solana Explorer',
    'https://github.com/solana-foundation/explorer/blob/b1231e17daaeaa011a520360944c4c469a1533f9/app/providers/accounts/flagged-accounts.tsx',
  );
const phishing = '71fMLFxUY2DLsDLtheFHyAhYyeJWUsnQMAuYtemdXo3w';
add(
  phishing,
  'reported',
  'Reported phishing',
  'Solscan / ChainPatrol',
  'https://solscan.io/account/' + phishing,
);
for (const [address, line] of Object.entries(research.lines))
  add(
    address,
    'research',
    'Phishing research flag',
    'SolPhishHunter',
    research.source + '#L' + line,
  );
export type WarningIndex = Record<string, AddressWarning[]>;
export const curatedWarnings: WarningIndex = Object.fromEntries(
  [...warnings].filter(([, items]) =>
    items.some((w) => w.publisher === 'Bitquery' || w.publisher === 'Solscan / ChainPatrol'),
  ),
);
export function addressWarnings(address: string, index?: WarningIndex): readonly AddressWarning[] {
  return index
    ? Object.hasOwn(index, address)
      ? index[address]
      : []
    : (warnings.get(address) ?? []);
}

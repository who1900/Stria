import type { Asset, Balance, Event, NormalizedTransaction } from './types.js';

// Each page has its own dictionaries, so a retry can start at any committed offset.
// Only fields with known types are packed. Additional evidence fields travel verbatim.
export const journalCodec = 'page-v1';
type PackedEvent = Omit<
  Event,
  | 'id'
  | 'actionId'
  | 'signature'
  | 'source'
  | 'target'
  | 'sourceOwner'
  | 'targetOwner'
  | 'program'
  | 'asset'
> & {
  id: string | number;
  actionId?: string | number;
  signature: string | 0;
  source: number;
  target: number;
  sourceOwner?: number;
  targetOwner?: number;
  program: number;
  asset: number;
};
type PackedBalance = Omit<Balance, 'account' | 'owner' | 'asset'> & {
  account: number;
  owner?: number;
  asset: number;
};
interface PackedPage {
  codec: typeof journalCodec;
  offset: number;
  strings: string[];
  assets: Asset[];
  transactions: (Omit<NormalizedTransaction, 'balances' | 'events'> & {
    balances: PackedBalance[];
    events: PackedEvent[];
  })[];
}

export function packJournalPage(transactions: NormalizedTransaction[], offset: number): PackedPage {
  const assets: Asset[] = [],
    strings: string[] = [];
  const assetIds = new Map<string, number>(),
    stringIds = new Map<string, number>();
  function stringRef(value: string) {
    const known = stringIds.get(value);
    if (known !== undefined) return known;
    const id = strings.push(value) - 1;
    stringIds.set(value, id);
    return id;
  }
  function assetRef(asset: Asset) {
    // The same mint can have different metadata in historic observations.
    const key = JSON.stringify(asset);
    const known = assetIds.get(key);
    if (known !== undefined) return known;
    const id = assets.push(asset) - 1;
    assetIds.set(key, id);
    return id;
  }
  const packed = transactions.map((tx) => {
    const localId = (id: string) =>
      id.startsWith(tx.signature) ? id.slice(tx.signature.length) : stringRef(id);
    return {
      ...tx,
      events: tx.events.map(({ sourceOwner, targetOwner, actionId, ...e }) => ({
        ...e,
        id: localId(e.id),
        signature: e.signature === tx.signature ? (0 as const) : e.signature,
        source: stringRef(e.source),
        target: stringRef(e.target),
        program: stringRef(e.program),
        ...(sourceOwner === undefined ? {} : { sourceOwner: stringRef(sourceOwner) }),
        ...(targetOwner === undefined ? {} : { targetOwner: stringRef(targetOwner) }),
        ...(actionId === undefined ? {} : { actionId: localId(actionId) }),
        asset: assetRef(e.asset),
      })),
      balances: tx.balances.map(({ owner, ...b }) => ({
        ...b,
        account: stringRef(b.account),
        ...(owner === undefined ? {} : { owner: stringRef(owner) }),
        asset: assetRef(b.asset),
      })),
    };
  });
  return { codec: journalCodec, offset, strings, assets, transactions: packed };
}

function lookup<T>(dictionary: T[], index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= dictionary.length)
    throw new Error('Invalid dictionary reference in the evidence journal.');
  return dictionary[index];
}

export function unpackJournalPage(page: PackedPage): NormalizedTransaction[] {
  if (page.codec !== journalCodec || !Array.isArray(page.strings) || !Array.isArray(page.assets))
    throw new Error('Unsupported evidence journal page.');
  const read = (id: number) => lookup(page.strings, id);
  return page.transactions.map((tx) => {
    const fullId = (id: string | number) => (typeof id === 'string' ? tx.signature + id : read(id));
    return {
      ...tx,
      events: tx.events.map(({ sourceOwner, targetOwner, actionId, ...e }) => ({
        ...e,
        id: fullId(e.id),
        signature: e.signature === 0 ? tx.signature : e.signature,
        source: read(e.source),
        target: read(e.target),
        program: read(e.program),
        ...(sourceOwner === undefined ? {} : { sourceOwner: read(sourceOwner) }),
        ...(targetOwner === undefined ? {} : { targetOwner: read(targetOwner) }),
        ...(actionId === undefined ? {} : { actionId: fullId(actionId) }),
        asset: { ...lookup(page.assets, e.asset) },
      })),
      balances: tx.balances.map(({ owner, ...b }) => ({
        ...b,
        account: read(b.account),
        ...(owner === undefined ? {} : { owner: read(owner) }),
        asset: { ...lookup(page.assets, b.asset) },
      })),
    };
  });
}

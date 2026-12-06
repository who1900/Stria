import JSONBig from 'json-bigint';
import { registry } from './registry.js';
export { registry };
import { config } from './config.js';
import { db } from './store.js';
import { normalize, applyTransferFees } from '../../packages/core/normalize.js';
import { feeCandidates } from '../../packages/core/transfer-fees.js';
import type { TransferFeeSchedule } from '../../packages/core/types.js';
import type { Coverage, NormalizedTransaction, Price } from '../../packages/core/types.js';
const json = JSONBig({ storeAsString: true });
let networkCheck: Promise<void> | undefined;
let nextRpc = 0,
  nextParser = 0;
async function throttle(parser = false) {
  const now = Date.now(),
    at = Math.max(now, parser ? nextParser : nextRpc);
  if (parser) nextParser = at + 1100;
  else nextRpc = at + 150;
  await new Promise((r) => setTimeout(r, at - now));
}
export const firstOwnerHistorySlot = 111491819;
export class Provider {
  calls = 0;
  credits = 0;
  constructor(
    public maxCalls = 200,
    public cancelled: () => Promise<boolean> = async () => false,
  ) {}
  async rpc(method: string, params: unknown[]): Promise<any> {
    if (method !== 'getGenesisHash') {
      networkCheck ??= this.rpc('getGenesisHash', []).then((hash) => {
        if (hash !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')
          throw new Error('Configured RPC is not Solana mainnet; refusing to mix networks');
      });
      try {
        await networkCheck;
      } catch (e) {
        networkCheck = undefined;
        throw e;
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.cancelled()) throw new Error('Cancelled');
      if (this.calls >= this.maxCalls) throw new Error('API request budget reached');
      await throttle();
      this.calls++;
      const res = await fetch(config.rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: this.calls, method, params }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
          continue;
        }
      }
      if (!res.ok) throw new Error(`RPC ${method}: HTTP ${res.status}`);
      const body = json.parse(await res.text());
      if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
      this.credits +=
        method === 'getTransactionsForAddress'
          ? Math.max(10, Math.ceil((body.result?.data?.length ?? 0) / 100) * 10)
          : method === 'getTransfersByAddress'
            ? 10
            : 1;
      return body.result;
    }
    throw new Error('RPC temporarily unavailable');
  }
  async transaction(signature: string, preserveExisting = false): Promise<NormalizedTransaction> {
    const cached = await db.query(
      'SELECT payload,source FROM raw_transactions WHERE signature=$1',
      [signature],
    );
    let raw: any,
      source = 'Solana RPC';
    if (cached.rowCount) {
      raw = cached.rows[0].payload;
      source = cached.rows[0].source;
    } else {
      raw = await this.rpc('getTransaction', [
        signature,
        { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 },
      ]);
      if (!raw) throw new Error('Transaction unavailable at finalized commitment');
    }
    if (raw.transactionIndex === undefined && !(preserveExisting && cached.rowCount)) {
      // Block signature order is needed for same-slot chronology; it is never guessed from time.
      const block = await this.rpc('getBlock', [
        raw.slot,
        {
          transactionDetails: 'signatures',
          rewards: false,
          commitment: 'finalized',
          maxSupportedTransactionVersion: 1,
        },
      ]);
      const index = block?.signatures?.indexOf(signature);
      if (index >= 0) raw.transactionIndex = index;
    }
    if (!(preserveExisting && cached.rowCount)) await this.cache(raw, source, preserveExisting);
    const parsed = await this.parsed([signature]);
    const tx = normalize(raw, registry.programs, registry.tips, source, parsed.get(signature));
    await this.transferFees([tx]);
    return tx;
  }
  // Ordinary Token-2022 transferChecked omits the withheld amount. Fetch only
  // mints with unmatched credits, in the same RPC budget as the history page.
  async transferFees(transactions: NormalizedTransaction[]) {
    const pending = transactions.filter((t) => feeCandidates(t).length);
    const mints = [...new Set(pending.flatMap(feeCandidates))];
    const schedules: Record<string, TransferFeeSchedule> = {};
    let unavailable = false;
    for (let i = 0; i < mints.length; i += 100) {
      const batch = mints.slice(i, i + 100);
      try {
        const result = await this.rpc('getMultipleAccounts', [
          batch,
          { encoding: 'jsonParsed', commitment: 'finalized' },
        ]);
        batch.forEach((mint, index) => {
          const account = result.value[index],
            data = account?.data?.parsed;
          const state =
            data?.type === 'mint' &&
            data.info.extensions?.find((x: any) => x.extension === 'transferFeeConfig')?.state;
          if (state)
            schedules[mint] = {
              slot: result.context.slot,
              owner: account.owner,
              older: state.olderTransferFee,
              newer: state.newerTransferFee,
            };
        });
      } catch (error) {
        if ((error as Error).message === 'Cancelled') throw error;
        // Preserve the original discrepancy. A missing schedule never proves a zero fee.
        unavailable = true;
        break;
      }
    }
    const warning =
      'Token-2022 fee schedules could not be loaded. Unmatched credits remain unresolved.';
    for (const tx of pending) {
      applyTransferFees(tx, schedules);
      tx.warnings = tx.warnings.filter((w) => w !== warning);
      if (unavailable && feeCandidates(tx).length) tx.warnings.push(warning);
    }
  }
  async parsed(signatures: string[]): Promise<Map<string, any>> {
    const out = new Map<string, any>();
    if (!config.helius || !signatures.length) return out;
    const cached = await db.query(
      'SELECT signature,payload FROM parsed_evidence WHERE signature=ANY($1)',
      [signatures],
    );
    cached.rows.forEach((r) => out.set(r.signature, r.payload));
    const missing = signatures.filter((s) => !out.has(s));
    if (!missing.length) return out;
    try {
      let response: Response | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await this.cancelled()) throw new Error('Cancelled');
        if (this.calls >= this.maxCalls) throw new Error('API request budget reached');
        await throttle(true);
        this.calls++;
        response = await fetch(
          `https://mainnet.helius-rpc.com/v1/parsed-events/transactions?api-key=${config.helius}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ transactions: missing, rawTransaction: 'none' }),
            signal: AbortSignal.timeout(25000),
          },
        );
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          await new Promise((r) =>
            setTimeout(
              r,
              Math.min(
                5000,
                Math.max(1100, Number(response!.headers.get('retry-after') ?? 0) * 1000),
              ),
            ),
          );
          continue;
        }
        break;
      }
      if (!response) throw new Error('Parsed Events unavailable');
      if (!response.ok) throw new Error(`Parsed Events HTTP ${response.status}`);
      const rows = json.parse(await response.text());
      if (!Array.isArray(rows)) throw new Error('Invalid Parsed Events response');
      this.credits += 10;
      for (const row of rows) {
        if (!missing.includes(row.signature)) continue;
        out.set(row.signature, row);
        await db.query(
          'INSERT INTO parsed_evidence(signature,payload) VALUES($1,$2) ON CONFLICT(signature) DO UPDATE SET payload=EXCLUDED.payload',
          [row.signature, JSON.stringify(row)],
        );
      }
    } catch (e) {
      for (const sig of missing)
        out.set(sig, { parserStatus: 'UNAVAILABLE', parserError: (e as Error).message });
    }
    return out;
  }
  async cache(raw: any, source: string, preserveExisting = false) {
    const sig = raw.transaction.signatures[0];
    await db.query(
      'INSERT INTO raw_transactions(signature,payload,source) VALUES($1,$2,$3) ON CONFLICT(signature) ' +
        (preserveExisting
          ? 'DO NOTHING'
          : 'DO UPDATE SET payload=EXCLUDED.payload,source=EXCLUDED.source'),
      [sig, JSON.stringify(raw), source],
    );
  }
  async history(
    address: string,
    fromSlot: number,
    toSlot: number,
    cursor?: string,
    toTime?: number,
    limit = 100,
    sortOrder: 'asc' | 'desc' = 'asc',
    fromTime?: number,
    existing?: ReadonlyMap<string, NormalizedTransaction>,
    exactAccount = false,
  ): Promise<{ transactions: NormalizedTransaction[]; coverage: Coverage }> {
    const transactions: NormalizedTransaction[] = [];
    let next: string | undefined,
      complete = false,
      reason = '';
    if (fromTime !== undefined && !config.helius)
      throw new Error(
        'Date search requires indexed address history. This provider supports pagination only.',
      );
    if (config.helius) {
      const response = await this.rpc('getTransactionsForAddress', [
        address,
        {
          transactionDetails: 'full',
          encoding: 'jsonParsed',
          sortOrder,
          limit,
          commitment: 'finalized',
          maxSupportedTransactionVersion: 1,
          filters: {
            slot: { gte: fromSlot, lte: toSlot },
            ...(toTime
              ? { blockTime: { ...(fromTime !== undefined ? { gte: fromTime } : {}), lte: toTime } }
              : {}),
            tokenAccounts: exactAccount ? 'none' : 'all',
          },
          ...(cursor ? { paginationToken: cursor } : {}),
        },
      ]);
      if (
        !Array.isArray(response?.data) ||
        (response.paginationToken != null &&
          (typeof response.paginationToken !== 'string' ||
            !response.paginationToken ||
            response.paginationToken === cursor))
      )
        throw new Error('Invalid history page or cursor');
      const parsed = await this.parsed(
        (response.data ?? [])
          .map((r: any) => r.transaction.signatures[0])
          .filter((id: string) => !existing?.has(id)),
      );
      for (const raw of response.data ?? []) {
        // The address endpoint can add transactionIndex to a prior getTransaction
        // response. Preserve the exact source bytes backing the saved evidence hash.
        const saved = existing?.get(raw.transaction.signatures[0]);
        if (saved) {
          if (saved.slot !== raw.slot)
            throw new Error('Saved transaction slot differs from provider history');
          transactions.push(saved);
          continue;
        }
        await this.cache(raw, 'Helius address history', exactAccount);
        transactions.push(
          normalize(
            raw,
            registry.programs,
            registry.tips,
            'Helius address history',
            parsed.get(raw.transaction.signatures[0]),
          ),
        );
      }
      await this.transferFees(transactions.filter((t) => !existing?.has(t.signature)));
      next = response.paginationToken ?? undefined;
      complete = !next && (exactAccount || fromSlot >= firstOwnerHistorySlot);
      reason = next
        ? 'More history pages remain'
        : complete
          ? exactAccount
            ? 'Provider returned the last exact account page'
            : 'Complete provider response for declared owner-aware interval'
          : 'Early owner metadata unavailable';
    } else {
      const signatures = await this.rpc('getSignaturesForAddress', [
        address,
        { limit, commitment: 'finalized', ...(cursor ? { before: cursor } : {}) },
      ]);
      for (const item of signatures) {
        if (
          item.slot >= fromSlot &&
          item.slot <= toSlot &&
          (!toTime || !item.blockTime || item.blockTime <= toTime)
        )
          transactions.push(
            existing?.get(item.signature) ?? (await this.transaction(item.signature, exactAccount)),
          );
      }
      next =
        signatures.length === limit && signatures.at(-1).slot >= fromSlot
          ? signatures.at(-1).signature
          : undefined;
      reason =
        'Standard RPC covers the requested account only; historical owner/token-account completeness is unknown';
    }
    return {
      transactions,
      coverage: {
        address,
        fromSlot,
        toSlot,
        provider: config.helius ? 'helius' : 'rpc',
        scope: toTime === undefined ? 'slot-interval' : 'research-window',
        fromTime,
        toTime,
        status: complete ? 'complete' : 'partial',
        reason,
        cursor: next,
        transactions: transactions.length,
      },
    };
  }
  async priceEvidence(transactions: NormalizedTransaction[]) {
    const buckets = new Map<number, Set<string>>();
    for (const tx of transactions)
      if (tx.time) {
        const time = Math.floor(tx.time / 3600) * 3600;
        const mints = buckets.get(time) ?? new Set<string>();
        tx.events.forEach((e) => mints.add(e.asset.mint));
        buckets.set(time, mints);
      }
    const prices: Price[] = [];
    for (const [time, mints] of [...buckets].slice(0, 24))
      prices.push(...(await this.prices([...mints], time)));
    prices.push(
      ...(await this.prices(
        transactions.flatMap((t) => t.events.map((e) => e.asset.mint)),
        Math.floor(Date.now() / 1000),
      )),
    );
    return prices;
  }
  async prices(mints: string[], time: number): Promise<Price[]> {
    if (!mints.length) return [];
    const ids = [...new Set(mints)]
      .slice(0, 50)
      .map((m) => (m === 'SOL' ? 'coingecko:solana' : `solana:${m}`));
    try {
      if (this.calls >= this.maxCalls || (await this.cancelled()))
        throw new Error('Price request budget reached');
      this.calls++;
      const response = await fetch(
        `https://coins.llama.fi/prices/historical/${Math.floor(time)}/${ids.join(',')}?searchWidth=1h`,
        { signal: AbortSignal.timeout(12000) },
      );
      if (!response.ok) throw new Error('Price source unavailable');
      const data: any = await response.json();
      return [...new Set(mints)].slice(0, 50).map((mint) => {
        const p = data.coins?.[mint === 'SOL' ? 'coingecko:solana' : `solana:${mint}`];
        const valid = p && Number.isFinite(p.price) && p.price >= 0;
        return {
          mint,
          price: valid ? p.price : null,
          observedAt: p?.timestamp ?? null,
          requestedAt: time,
          source: 'DefiLlama',
          status: !valid
            ? 'unavailable'
            : Math.abs(p.timestamp - time) > 3600
              ? 'stale'
              : 'available',
        };
      });
    } catch {
      return [...new Set(mints)].map((mint) => ({
        mint,
        price: null,
        observedAt: null,
        requestedAt: time,
        source: 'DefiLlama',
        status: 'unavailable',
      }));
    }
  }
}

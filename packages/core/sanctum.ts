import bs58 from 'bs58';
import {
  SYSTEM,
  TOKEN,
  WSOL,
  type Action,
  type Event,
  type NormalizedTransaction,
} from './types.js';

const router = 'stkitrT1Uoy18Dk1fTrgPw8W6MVzoCfYoAFT4MLsmhq';
const stake = 'Stake11111111111111111111111111111111111111';
const source =
  'https://github.com/igneous-labs/stakedex-sdk/blob/87685585cb246e7e0d75e9d59606707d8a20d336/interfaces/stakedex_interface/src/instructions.rs';
// SPL Stake Pool and Sanctum's compatible single- and multi-validator programs.
const programs = new Set([
  'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
  'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
  'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn',
]);
export const isSanctum = (program: string) => program === router;
const sum = (events: Event[]) => events.reduce((n, e) => n + BigInt(e.amount), 0n);
const only = (events: Event[]) => (events.length === 1 ? events[0] : undefined);
const bytes = (data?: string) => (data ? bs58.decode(data) : new Uint8Array());
const amount = (b: Uint8Array) =>
  new DataView(b.buffer, b.byteOffset, b.length).getBigUint64(1, true);

// Validate the stake-pool CPI independently of the router. Only movements in
// that subtree can prove minting or redemption. The router's own payout is a
// separate transfer and may be smaller than the amount delivered by the pool.
export function decodeSanctum(tx: NormalizedTransaction, raw: any) {
  if (tx.failed) return;
  const msg = raw.transaction.message;
  const keys = msg.accountKeys.map((k: any) => k.pubkey ?? k);
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(
      ...(raw.meta.loadedAddresses?.writable ?? []),
      ...(raw.meta.loadedAddresses?.readonly ?? []),
    );
  const key = (k: string | number): string => (typeof k === 'number' ? keys[k] : k);
  const program = (ix: any) => key(ix?.programId ?? ix?.programIdIndex);
  for (const { index, instructions: inner } of raw.meta.innerInstructions ?? []) {
    const endOf = (i: number, depth: number) => {
      let end = i + 1;
      while (end < inner.length && inner[end].stackHeight > depth) end++;
      return end;
    };
    for (let i = -1; i < inner.length; i++) {
      const ix = i < 0 ? msg.instructions[index] : inner[i];
      if (program(ix) !== router) continue;
      const data = bytes(ix.data),
        depth = i < 0 ? 1 : ix.stackHeight;
      if (!depth || data.length !== 9 || ![0, 8].includes(data[0]) || !amount(data)) continue;
      const deposit = data[0] === 0,
        a: string[] = (ix.accounts ?? []).map(key);
      const [user, from, to, bridge] = a,
        mint = a[deposit ? 6 : 4],
        vault = deposit ? a[5] : bridge;
      const [provider, pool, authority, reserve, manager] = a.slice(deposit ? 10 : 7);
      if (
        !programs.has(provider) ||
        !manager ||
        !mint ||
        mint === WSOL ||
        from === to ||
        a[deposit ? 7 : 5] !== WSOL ||
        a[deposit ? 8 : 6] !== TOKEN ||
        (deposit && a[9] !== SYSTEM)
      )
        continue;
      const end = endOf(i, depth);
      if (end < inner.length && inner[end].stackHeight == null) continue;
      const calls: number[] = [];
      for (let j = i + 1; j < end; j++)
        if (inner[j].stackHeight === depth + 1 && program(inner[j]) === provider) calls.push(j);
      if (calls.length !== 1) continue;
      const j = calls[0],
        child = inner[j],
        stop = endOf(j, depth + 1),
        op = bytes(child.data);
      if (op.length !== 9 || op[0] !== (deposit ? 14 : 16) || amount(op) !== amount(data)) continue;
      const expected = deposit
        ? [pool, authority, reserve, a[4], vault, manager, vault, mint, SYSTEM, TOKEN]
        : [pool, authority, user, from, reserve, vault, manager, mint, a[12], a[13], stake, TOKEN];
      if (expected.some((k, n) => !k || key(child.accounts?.[n]) !== k)) continue;
      const pos = (e: Event) => Number(e.path.split('.')[1]);
      const events = tx.events.filter(
        (e) => e.path.startsWith(index + '.') && pos(e) > i && pos(e) < end,
      );
      const direct = events.filter((e) => inner[pos(e)].stackHeight === depth + 1);
      const nested = events.filter(
        (e) => pos(e) > j && pos(e) < stop && inner[pos(e)].stackHeight === depth + 2,
      );
      const info = (e: Event) => inner[pos(e)].parsed?.info;
      const output = only(
        direct.filter(
          (e) =>
            e.kind === 'transfer' &&
            e.program === TOKEN &&
            e.source === vault &&
            e.target === to &&
            e.asset.mint === (deposit ? mint : WSOL),
        ),
      );
      if (
        !output ||
        pos(output) < stop ||
        info(output)?.authority !== vault ||
        BigInt(output.amount) <= 0n
      )
        continue;
      let input: Event | undefined, fees: Event[], gross: bigint;
      if (deposit) {
        input = only(
          direct.filter(
            (e) =>
              e.kind === 'transfer' &&
              e.program === TOKEN &&
              e.asset.mint === WSOL &&
              e.source === from &&
              e.target === bridge,
          ),
        );
        const unwrap = only(
          direct.filter((e) => e.kind === 'unwrap' && e.source === bridge && e.target === a[4]),
        );
        const funding = only(
          nested.filter(
            (e) =>
              e.kind === 'transfer' &&
              e.program === SYSTEM &&
              e.source === a[4] &&
              e.target === reserve,
          ),
        );
        if (
          !input ||
          info(input)?.authority !== user ||
          !unwrap ||
          !funding ||
          pos(input) >= pos(unwrap) ||
          pos(unwrap) >= j ||
          BigInt(input.amount) !== amount(data) ||
          unwrap.amount !== input.amount ||
          funding.amount !== input.amount
        )
          continue;
        const minted = nested.filter((e) => e.kind === 'mint' && e.asset.mint === mint);
        if (
          !minted.length ||
          minted.some(
            (e) =>
              e.program !== TOKEN ||
              info(e)?.mintAuthority !== authority ||
              ![vault, manager].includes(e.target),
          )
        )
          continue;
        fees = minted.filter((e) => e.target === manager && manager !== vault);
        gross = sum(minted) - sum(fees);
      } else {
        input = only(
          nested.filter(
            (e) =>
              e.kind === 'burn' &&
              e.program === TOKEN &&
              e.source === from &&
              e.asset.mint === mint,
          ),
        );
        fees = nested.filter(
          (e) =>
            e.kind === 'transfer' &&
            e.program === TOKEN &&
            e.asset.mint === mint &&
            e.source === from &&
            e.target === manager,
        );
        const withdrawn = only(
          nested.filter(
            (e) =>
              e.kind === 'transfer' &&
              e.program === stake &&
              e.source === reserve &&
              e.target === vault,
          ),
        );
        const wrap = only(
          direct.filter((e) => e.kind === 'wrap' && e.target === vault && e.asset.mint === WSOL),
        );
        if (
          !input ||
          [input, ...fees].some((e) => info(e)?.authority !== user) ||
          BigInt(input.amount) <= 0n ||
          BigInt(input.amount) + sum(fees) !== amount(data) ||
          !withdrawn ||
          info(withdrawn)?.withdrawAuthority !== authority ||
          !wrap ||
          pos(wrap) < stop ||
          pos(wrap) >= pos(output) ||
          wrap.amount !== withdrawn.amount
        )
          continue;
        gross = BigInt(wrap.amount);
      }
      const retained = gross - BigInt(output.amount);
      if (retained < 0n) continue;
      // The fee account can already hold funds. Check its entire token delta,
      // including other invocations, before reporting a retained amount.
      const balance = tx.balances.find(
        (b) => b.account === vault && b.asset.id === output.asset.id,
      );
      if (!balance || balance.owner !== vault) continue;
      const vaultChange = (movements: Event[]) =>
        movements
          .filter((e) => e.asset.id === output.asset.id)
          .reduce(
            (n, e) =>
              n +
              (e.target === vault && e.kind !== 'unwrap' ? BigInt(e.amount) : 0n) -
              (e.source === vault && e.kind !== 'wrap' ? BigInt(e.amount) : 0n),
            0n,
          );
      if (
        vaultChange(events) !== retained ||
        vaultChange(tx.events) !== BigInt(balance.post) - BigInt(balance.pre)
      )
        continue;
      const path = i < 0 ? String(index) : index + '.' + i,
        id = tx.signature + ':action:' + path;
      const action: Action = {
        id,
        path,
        signature: tx.signature,
        program: router,
        protocol: 'Sanctum',
        kind: 'swap',
        source,
        instruction: deposit ? 'stake_wrapped_sol' : 'withdraw_wrapped_sol',
        ...(i >= 0 ? { innerEnd: end } : {}),
        accounts: {
          user,
          user_source: from,
          user_destination: to,
          stake_pool: pool,
          stake_program: provider,
          reserve,
          withdraw_authority: authority,
          manager_fee: manager,
          router_fee: vault,
          stake_mint: mint,
        },
        args: { amount: String(amount(data)) },
        eventIds: events.map((e) => e.id),
        poolSwap: {
          pool: null,
          input: input.id,
          output: output.id,
          ...(fees.length ? { fees: fees.map((e) => e.id) } : {}),
          settlement: {
            kind: deposit ? 'stake-deposit' : 'stake-withdraw',
            address: pool,
            ...(retained ? { retained: { amount: String(retained), account: vault } } : {}),
          },
        },
      };
      const existing = tx.actions.find((a) => a.id === id);
      if (existing) Object.assign(existing, action);
      else tx.actions.push(action);
    }
  }
}

import { WSOL, ordered, type Action, type Event, type NormalizedTransaction } from './types.js';

const pump = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const amm = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const cpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';

function inside(action: Action, path: string) {
  const [outer, index] = path.split('.'),
    [top, inner] = action.path.split('.');
  return (
    outer === top &&
    index !== undefined &&
    (inner === undefined ||
      (action.innerEnd !== undefined &&
        Number(index) > Number(inner) &&
        Number(index) < action.innerEnd))
  );
}
function unique<T>(items: T[]) {
  return items.length === 1 ? items[0] : undefined;
}
export interface ReserveLeg {
  receipt: Event;
  vault: string;
  sourceAmount: string;
  sourceMint: string;
  before?: string;
  after?: string;
  redeemed?: Event;
  onward: Event[];
}
export interface PoolMovement {
  kind: 'withdrawal' | 'migration';
  pool: string;
  destination: string;
  action: Action;
  slot: number;
  time: number | null;
  legs: ReserveLeg[];
  migrationFee?: string;
  boostVault?: string;
}
function withdrawal(tx: NormalizedTransaction, a: Action): PoolMovement | undefined {
  const k = a.accounts;
  const isPump = a.program === amm;
  const pairs = isPump
    ? [
        [k.pool_base_token_account, k.user_base_token_account, k.base_mint],
        [k.pool_quote_token_account, k.user_quote_token_account, k.quote_mint],
      ]
    : [
        [k.token_0_vault, k.token_0_account, k.vault_0_mint],
        [k.token_1_vault, k.token_1_account, k.vault_1_mint],
      ];
  const scoped = tx.events.filter((e) => inside(a, e.path));
  if (
    !scoped.some(
      (e) =>
        e.kind === 'burn' &&
        e.asset.mint === k.lp_mint &&
        e.source === (isPump ? k.user_pool_token_account : k.owner_lp_token) &&
        BigInt(e.amount) > 0n,
    )
  )
    return;
  const legs: ReserveLeg[] = [];
  for (const [vault, to, mint] of pairs) {
    const e = unique(
      scoped.filter(
        (e) =>
          e.kind === 'transfer' && e.source === vault && e.target === to && e.asset.mint === mint,
      ),
    );
    if (!e) return;
    const debit = [
      ...scoped.filter(
        (f) => f.kind === 'fee' && f.source === vault && f.path === e.path && f.asset.mint === mint,
      ),
      e,
    ].reduce((n, x) => n + BigInt(x.amount), 0n);
    const b = tx.balances.find((b) => b.account === vault && b.asset.mint === mint);
    const changes = tx.events.filter(
      (x) => x.asset.mint === mint && (x.target === vault || x.source === vault),
    );
    const delta = (n: bigint, x: Event) =>
      n +
      (x.target === vault ? BigInt(x.amount) : 0n) -
      (x.source === vault ? BigInt(x.amount) : 0n);
    const reconciled = b && changes.reduce(delta, BigInt(b.pre)) === BigInt(b.post);
    const before = reconciled
      ? changes.filter((x) => x.ordinal < e.ordinal).reduce(delta, BigInt(b.pre))
      : undefined;
    legs.push({
      receipt: e,
      vault,
      sourceAmount: String(debit),
      sourceMint: mint,
      before: before?.toString(),
      after: b?.post,
      redeemed:
        mint === WSOL &&
        !tx.events.some(
          (x) => x.id !== e.id && x.asset.mint === WSOL && x.target === to && x.ordinal > e.ordinal,
        ) &&
        !tx.balances.some((b) => b.account === to && b.asset.mint === mint && b.pre !== '0')
          ? unique(
              tx.events.filter(
                (x) =>
                  x.ordinal > e.ordinal &&
                  x.kind === 'unwrap' &&
                  x.source === to &&
                  x.amount === e.amount,
              ),
            )
          : undefined,
      onward: [],
    });
  }
  return {
    kind: 'withdrawal',
    pool: isPump ? k.pool : k.pool_state,
    destination: isPump ? k.user : k.owner,
    slot: tx.slot,
    time: tx.time,
    action: a,
    legs,
  };
}
function migration(tx: NormalizedTransaction, a: Action): PoolMovement | undefined {
  const k = a.accounts;
  if (k.pump_amm !== amm) return;
  const base = k.mint ?? k.base_mint,
    quote = k.wsol_mint ?? k.quote_mint;
  const create = unique(
    tx.actions.filter(
      (c) =>
        inside(a, c.path) &&
        c.program === amm &&
        c.instruction === 'create_pool' &&
        c.accounts.pool === k.pool &&
        c.accounts.base_mint === base &&
        c.accounts.quote_mint === quote &&
        c.accounts.pool_base_token_account === k.pool_base_token_account &&
        c.accounts.pool_quote_token_account === k.pool_quote_token_account,
    ),
  );
  const complete = unique(
    tx.actions.filter(
      (c) =>
        inside(a, c.path) &&
        c.program === pump &&
        c.instruction === 'CompletePumpAmmMigrationEvent' &&
        c.args.pool === k.pool &&
        c.args.mint === base &&
        c.args.bonding_curve === k.bonding_curve,
    ),
  );
  if (!create || !complete) return;
  // Earlier evidence revisions retain instruction paths and authenticated program events.
  const emitted = unique(
    tx.actions.filter(
      (c) =>
        inside(a, c.path) &&
        c.program === amm &&
        c.instruction === 'CreatePoolEvent' &&
        c.args.pool === k.pool &&
        c.args.creator === k.pool_authority &&
        c.args.base_mint === base &&
        c.args.quote_mint === quote,
    ),
  );
  const inCreate = (e: Event, side: number) =>
    inside(create, e.path) ||
    (create.innerEnd === undefined &&
      emitted &&
      inside(a, e.path) &&
      Number(create.path.split('.')[1]) < Number(e.path.split('.')[1]) &&
      Number(e.path.split('.')[1]) < Number(emitted.path.split('.')[1]) &&
      emitted.args[side === 0 ? 'base_amount_in' : 'quote_amount_in'] === e.amount);
  const legs: ReserveLeg[] = [];
  const fee = String(complete.args.pool_migration_fee ?? '');
  for (const [i, [vault, mint, from, curveVault]] of [
    [
      k.pool_base_token_account,
      base,
      k.pool_authority_mint_account,
      k.associated_bonding_curve ?? k.associated_base_bonding_curve,
    ],
    [
      k.pool_quote_token_account,
      quote,
      k.pool_authority_wsol_account ?? k.pool_authority_quote_account,
      k.associated_quote_bonding_curve,
    ],
  ].entries()) {
    const receipt = unique(
      tx.events.filter(
        (e) =>
          inCreate(e, i) &&
          e.kind === 'transfer' &&
          e.target === vault &&
          e.source === from &&
          e.asset.mint === mint,
      ),
    );
    if (!receipt || BigInt(receipt.amount) <= 0n) return;
    const b = tx.balances.find(
      (b) => b.account === vault && b.asset.mint === mint && b.owner === k.pool,
    );
    if (!b) return;
    const upstream = unique(
      tx.events.filter(
        (e) =>
          inside(a, e.path) &&
          e.ordinal < receipt.ordinal &&
          e.kind === 'transfer' &&
          e.source === curveVault &&
          e.target === from &&
          e.asset.mint === mint,
      ),
    );
    let sourceAmount = upstream?.amount,
      sourceMint = mint;
    if (
      !upstream &&
      i === 1 &&
      mint === WSOL &&
      /^\d+$/.test(fee) &&
      complete.args.sol_amount === receipt.amount
    ) {
      const balance = tx.balances.find(
        (b) => b.account === k.bonding_curve && b.asset.mint === 'SOL',
      );
      const debit = BigInt(receipt.amount) + BigInt(fee);
      if (
        balance &&
        BigInt(balance.pre) - BigInt(balance.post) === debit &&
        tx.events.some(
          (e) =>
            inside(a, e.path) &&
            e.kind === 'wrap' &&
            e.target === from &&
            e.amount === receipt.amount,
        )
      ) {
        sourceAmount = String(debit);
        sourceMint = 'SOL';
      }
    }
    if (!sourceAmount || BigInt(sourceAmount) < BigInt(receipt.amount)) return;
    legs.push({
      receipt,
      vault,
      sourceMint,
      sourceAmount,
      after: b.post,
      onward: tx.events.filter(
        (e) =>
          e.ordinal > receipt.ordinal &&
          e.kind === 'transfer' &&
          (e.source === vault || e.target === vault) &&
          e.asset.mint === mint,
      ),
    });
  }
  const boost = tx.actions.find(
    (b) =>
      inside(a, b.path) &&
      b.program === amm &&
      b.instruction === 'init_boost' &&
      b.accounts.pool === k.pool,
  );
  return {
    kind: 'migration',
    pool: k.bonding_curve,
    destination: k.pool,
    slot: tx.slot,
    time: tx.time,
    action: a,
    legs,
    migrationFee: legs.some((l) => l.sourceMint === 'SOL') ? fee : undefined,
    boostVault: boost?.accounts.boost_vault,
  };
}
export function poolMovements(transactions: NormalizedTransaction[]): PoolMovement[] {
  const result: PoolMovement[] = [];
  for (const tx of ordered(transactions)) {
    if (tx.failed) continue;
    for (const a of tx.actions) {
      const v =
        (a.program === amm || a.program === cpmm) && a.instruction === 'withdraw'
          ? withdrawal(tx, a)
          : a.program === pump && ['migrate', 'migrate_v2'].includes(a.instruction)
            ? migration(tx, a)
            : undefined;
      if (v) result.push(v);
    }
  }
  return result;
}

// A replenished vault or a missing reserve breaks a sequence. Only compare like assets.
export function withdrawalWindow(all: PoolMovement[], end: number) {
  const last = all[end],
    group = [last];
  if (last.kind === 'withdrawal' && last.time !== null) {
    for (let i = end - 1; i >= 0; i--) {
      const prior = all[i];
      if (prior.pool !== last.pool) continue;
      if (
        prior.kind !== 'withdrawal' ||
        prior.time === null ||
        prior.time > last.time ||
        last.time - prior.time > 300
      )
        break;
      if (
        !prior.legs.every((p) => {
          const next = group[0].legs.find((n) => n.vault === p.vault);
          return (
            p.before !== undefined &&
            next?.before !== undefined &&
            BigInt(p.before) - BigInt(p.sourceAmount) === BigInt(next.before)
          );
        })
      )
        break;
      group.unshift(prior);
    }
  }
  const bps = last.legs.map((l) => {
    const first = group[0].legs.find((p) => p.vault === l.vault);
    if (!first?.before || BigInt(first.before) <= 0n) return null;
    let debit = 0n;
    for (const item of group)
      debit += BigInt(item.legs.find((p) => p.vault === l.vault)!.sourceAmount);
    return Number((debit * 10000n) / BigInt(first.before));
  });
  return {
    group,
    bps,
    large: last.kind === 'withdrawal' && bps.every((n) => n !== null && n >= 2000),
  };
}

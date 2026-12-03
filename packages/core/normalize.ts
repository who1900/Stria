import { verifyLotFills } from './lot-fills.js';
import { verifyJupiter } from './jupiter-evidence.js';
import { settleNative } from './native-settlement.js';
import { decodeNativeAdjustments } from './native-adjustments.js';
import { splitWithheld } from './transfer-fees.js';
import { decodeOkxSwap } from './okx-swap.js';
import { nonceOperations, type NonceOperation } from './nonce.js';
import { decodePoolSwaps, fixedPoolAction, poolDecoderVersion } from './pool-swaps.js';
import { decodeMovementEvidence } from './movement-evidence.js';
import { canonicalSymbol, missingSymbol } from './token-symbol.js';
import { evidenceHash } from './evidence.js';
import bs58 from 'bs58';
import { decodeInstruction, isAnchorEvent, type ProgramSpec } from './idl.js';
import {
  SOL,
  SYSTEM,
  TOKEN,
  TOKEN22,
  WSOL,
  assetKey,
  type Asset,
  type Event,
  type Balance,
  type Action,
  type NormalizedTransaction,
} from './types.js';

const integer = (v: unknown) => {
  if (!['string', 'number', 'bigint'].includes(typeof v)) throw new Error('Invalid integer amount');
  if (typeof v === 'number' && !Number.isSafeInteger(v))
    throw new Error('Unsafe numeric RPC amount');
  const s = String(v);
  if (!/^-?\d+$/.test(s)) throw new Error('Invalid integer amount');
  return BigInt(s);
};
const tokenAsset = (mint: string, decimals: number, program = TOKEN): Asset => ({
  id: `mainnet:${program}:${mint}`,
  mint,
  decimals,
  program,
  symbol: canonicalSymbol(mint) ?? missingSymbol(mint),
});
const bytesHex = (v: any) =>
  Array.isArray(v) ? Buffer.from(v).toString('hex') : typeof v === 'string' ? v : undefined;
function findField(obj: any, names: string[]): any {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const [k, v] of Object.entries(obj))
    if (names.includes(k.replaceAll('_', '').toLowerCase())) return v;
  for (const v of Object.values(obj)) {
    const found = findField(v, names);
    if (found !== undefined) return found;
  }
}
function accountKeys(raw: any) {
  const msg = raw.transaction.message,
    m = raw.meta;
  const keys: string[] = msg.accountKeys.map((k: any) => (typeof k === 'string' ? k : k.pubkey));
  if (typeof msg.accountKeys[0] === 'string')
    keys.push(...(m.loadedAddresses?.writable ?? []), ...(m.loadedAddresses?.readonly ?? []));
  return keys;
}
function nonceWithdrawal(tx: NormalizedTransaction, n: NonceOperation) {
  if (
    n.kind !== 'withdraw' ||
    n.status !== 'applied' ||
    n.account === n.destination ||
    n.lamports === '0'
  )
    return false;
  const id = tx.signature + ':' + n.path + ':nonce-withdraw';
  if (tx.events.some((e) => e.id === id)) return false;
  tx.events.push({
    id,
    signature: tx.signature,
    path: n.path,
    ordinal: tx.events.length,
    slot: tx.slot,
    time: tx.time,
    transactionIndex: tx.index,
    kind: 'transfer',
    source: n.account,
    target: n.destination,
    amount: n.lamports,
    asset: SOL,
    program: SYSTEM,
    evidence: tx.signature + ' / instruction ' + n.path + ' · System nonce withdrawal',
  });
  return true;
}
export function normalize(
  raw: any,
  specs: ProgramSpec[],
  tips: string[] = [],
  source = 'Solana RPC',
  supplemental?: any,
): NormalizedTransaction {
  raw = raw.result ?? raw;
  if (!raw?.transaction?.message || !raw.meta)
    throw new Error('Missing transaction or execution metadata');
  const m = raw.meta,
    signature = raw.transaction.signatures?.[0];
  if (typeof signature !== 'string' || bs58.decode(signature).length !== 64)
    throw new Error('Invalid transaction signature');
  if (!['legacy', 0, 1, undefined].includes(raw.version))
    throw new Error(`Unsupported transaction version ${raw.version}`);
  const keys = accountKeys(raw);
  if (keys.length !== m.preBalances.length || keys.length !== m.postBalances.length)
    throw new Error('Account index / balance length mismatch');
  const tx: NormalizedTransaction = {
    signature,
    slot: Number(raw.slot),
    index: raw.transactionIndex ?? null,
    time: raw.blockTime ?? null,
    version: raw.version ?? 'legacy',
    failed: !!m.err,
    fee: integer(m.fee).toString(),
    priorityFee: null,
    computeUnits: m.computeUnitsConsumed ?? null,
    events: [],
    balances: [],
    actions: [],
    warnings: [],
    source,
    fetchedAt: new Date().toISOString(),
    hash: evidenceHash(raw),
  };
  if (supplemental && supplemental.parserStatus !== 'OK')
    tx.warnings.push(
      `Supplemental parser unavailable: ${supplemental.parserError ?? supplemental.parserStatus}; using local instruction decoders`,
    );
  const tokenInfo = new Map<string, { asset: Asset; owner?: string }>();
  const tokenBalances = new Map<string, Balance>();
  for (const side of ['pre', 'post'] as const)
    for (const b of m[side + 'TokenBalances'] ?? []) {
      const account = keys[b.accountIndex];
      if (!account) throw new Error('Invalid token account index');
      const a = tokenAsset(b.mint, b.uiTokenAmount.decimals, b.programId ?? TOKEN);
      const old = tokenInfo.get(account);
      if (old?.owner && b.owner && old.owner !== b.owner)
        tx.warnings.push(`Ownership changed: ${account}`);
      tokenInfo.set(account, { asset: a, owner: b.owner ?? old?.owner });
      const key = assetKey(account, a),
        row = tokenBalances.get(key) ?? { account, asset: a, owner: b.owner, pre: '0', post: '0' };
      row[side] = integer(b.uiTokenAmount.amount).toString();
      tokenBalances.set(key, row);
    }
  keys.forEach((account, i) =>
    tx.balances.push({
      account,
      asset: SOL,
      pre: integer(m.preBalances[i]).toString(),
      post: integer(m.postBalances[i]).toString(),
    }),
  );
  tx.balances.push(...tokenBalances.values());
  const instructions = instructionRows(raw);
  const nonce = nonceOperations(raw, keys, instructions);
  if (nonce.length) tx.nonce = nonce;
  tx.initializedMints = instructions
    .filter(
      ({ ix }) =>
        [TOKEN, TOKEN22].includes(ix.programId ?? keys[ix.programIdIndex]) &&
        ['initializeMint', 'initializeMint2'].includes(ix.parsed?.type),
    )
    .map(({ ix }) => ix.parsed.info.mint);
  tx.instructionPrograms = [
    ...new Set<string>(
      instructions.map(({ ix }) => ix.programId ?? keys[ix.programIdIndex]).filter(Boolean),
    ),
  ];
  let computeLimit: bigint | undefined,
    computePrice = 0n;
  for (const { ix } of instructions)
    if (
      (ix.programId ?? keys[ix.programIdIndex]) === 'ComputeBudget111111111111111111111111111111' &&
      ix.data
    ) {
      const bytes = bs58.decode(ix.data);
      if (bytes[0] === 2 && bytes.length === 5)
        computeLimit = BigInt(Buffer.from(bytes).readUInt32LE(1));
      if (bytes[0] === 3 && bytes.length === 9)
        computePrice = Buffer.from(bytes).readBigUInt64LE(1);
    }
  if (!computePrice) tx.priorityFee = '0';
  else if (computeLimit !== undefined && computeLimit <= 1_400_000n) {
    const fee = (computePrice * computeLimit + 999_999n) / 1_000_000n;
    if (fee <= BigInt(tx.fee)) tx.priorityFee = fee.toString();
  }
  let ordinaryId = 0;
  const emit = (
    e: Omit<
      Event,
      'id' | 'signature' | 'slot' | 'transactionIndex' | 'time' | 'ordinal' | 'evidence'
    >,
  ) => {
    if (BigInt(e.amount) < 0n) throw new Error('Negative event amount');
    // A batch is one CPI. Give its children their own namespace so decoding it
    // never renumbers later transfers referenced by saved maps and annotations.
    const n = e.batchIndex == null ? ordinaryId++ : 'batch-' + e.batchIndex + '-' + e.kind;
    tx.events.push({
      ...e,
      id: `${signature}:${e.path}:${n}`,
      signature,
      slot: tx.slot,
      transactionIndex: tx.index,
      time: tx.time,
      ordinal: tx.events.length,
      evidence:
        `${signature} / instruction ${e.path}` +
        (e.batchIndex == null ? '' : ' · batch item ' + (e.batchIndex + 1)),
    });
  };
  emit({
    path: 'fee',
    kind: 'fee',
    source: keys[0],
    target: 'system:network-fee',
    asset: SOL,
    amount: tx.fee,
    program: SYSTEM,
  });
  if (tx.failed) {
    tx.poolDecoderVersion = poolDecoderVersion;
    return tx;
  }
  // Initializers expose even transient token accounts that are absent from balance metadata.
  for (const { ix } of instructions) {
    const info = ix.parsed?.info;
    if (!info) continue;
    if (
      /^initializeAccount/.test(ix.parsed.type) &&
      info.mint &&
      info.owner &&
      !tokenInfo.has(info.account)
    ) {
      const known = [...tokenInfo.values()].find((t) => t.asset.mint === info.mint);
      if (known || info.mint === WSOL) {
        const asset = known?.asset ?? tokenAsset(WSOL, 9, ix.programId);
        tokenInfo.set(info.account, { asset, owner: info.owner });
        tx.balances.push({ account: info.account, owner: info.owner, asset, pre: '0', post: '0' });
      }
    }
  }
  const ancestry = new Map<number, { action: Action; depth: number }[]>();
  for (const row of instructions) {
    const { ix, path, top } = row,
      program = ix.programId ?? keys[ix.programIdIndex],
      parsed = ix.parsed;
    const depth = ix.stackHeight ?? (path.includes('.') ? 2 : 1),
      stack = ancestry.get(top) ?? [];
    while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
    ancestry.set(top, stack);
    const accountList = (ix.accounts ?? []).map((a: any) => (typeof a === 'number' ? keys[a] : a));
    const spec = specs.find((s) => s.address === program);
    let action: Action | undefined;
    if (!spec && ix.data) action = fixedPoolAction(signature, path, program, ix.data, accountList);
    if (action) {
      tx.actions.push(action);
      stack.push({ action, depth });
    }
    if (spec && ix.data) {
      try {
        let decoded = decodeInstruction(spec, ix.data, accountList);
        const external =
          supplemental?.parserStatus === 'OK' &&
          supplemental.parsed?.instructions?.find(
            (d: any) =>
              d.programId === program &&
              d.rawData === ix.data &&
              d.instructionIndex === top &&
              (path.includes('.')
                ? d.innerInstructionIndex === Number(path.split('.')[1])
                : d.innerInstructionIndex === null || d.innerInstructionIndex === undefined) &&
              JSON.stringify(d.rawAccounts) === JSON.stringify(accountList),
          );
        let decoderSource = spec.source;
        if ((!decoded || decoded.error) && external?.instructionName && external.decoded?.args) {
          decoded = {
            name: external.instructionName,
            args: external.decoded.args,
            accounts: Object.fromEntries(
              (external.decoded.accounts ?? []).map((a: any) => [a.name, a.pubkey]),
            ),
            error: undefined,
          };
          decoderSource = 'https://www.helius.dev/docs/parsed-events';
        }
        if (decoded) {
          const name = decoded.name.toLowerCase(),
            isSwap =
              spec.category === 'dex' &&
              !name.endsWith('event') &&
              /swap|route|^buy|^sell/.test(name) &&
              !isAnchorEvent(bs58.decode(ix.data));
          const isBridge =
            spec.category === 'bridge' &&
            /transfer.*(native|wrapped)|deposit.*burn|create.*order|init.*order|swap.*bridge|send.*order/.test(
              name,
            ) &&
            !/redeem|complete|fulfill|cancel|refund/.test(name);
          action = {
            id: `${signature}:action:${path}`,
            signature,
            path,
            protocol: spec.name,
            program,
            kind: isSwap ? 'swap' : isBridge ? 'bridge' : 'program',
            instruction: decoded.name,
            args: decoded.args,
            accounts: decoded.accounts,
            eventIds: [],
            source: decoderSource,
          };
          if (decoded.error) tx.warnings.push(`${spec.name} ${path}: ${decoded.error}`);
          if (isBridge) {
            const dest = findField(decoded.args, [
              'destinationdomain',
              'recipientchain',
              'tochain',
              'takechainid',
              'destchainid',
              'chainid',
              'targetchain',
              'destinationchain',
              'destinationchainid',
            ]);
            action.bridge = {
              mode: spec.mode ?? 'protocol',
              destination:
                typeof dest === 'string'
                  ? dest
                  : Array.isArray(dest) && dest.length
                    ? BigInt('0x' + bytesHex(dest)).toString()
                    : undefined,
              recipient: bytesHex(
                findField(decoded.args, [
                  'mintrecipient',
                  'recipient',
                  'receiverdst',
                  'destaddr',
                  'targetaddress',
                  'destaddress',
                ]),
              ),
              message: bytesHex(findField(decoded.args, ['nonce', 'orderid'])),
              status: 'source-executed',
            };
          }
          if (
            path.includes('.') &&
            ix.stackHeight != null &&
            ['withdraw', 'create_pool', 'migrate', 'migrate_v2'].includes(decoded.name)
          ) {
            const inner =
              m.innerInstructions?.find((group: any) => group.index === top)?.instructions ?? [];
            let end = Number(path.split('.')[1]) + 1;
            while (end < inner.length && inner[end].stackHeight > ix.stackHeight) end++;
            if (end === inner.length || inner[end].stackHeight != null) action.innerEnd = end;
          }
          tx.actions.push(action);
          const pump = stack.find(
            (x) => x.action.protocol === 'Pump.fun' && /^sell/.test(x.action.instruction),
          )?.action;
          if (
            pump &&
            decoded.name === 'TradeEvent' &&
            decoded.args.is_buy === false &&
            [SYSTEM, WSOL, undefined].includes(decoded.args.quote_mint as any)
          ) {
            const d = decoded.args as any,
              curve = pump.accounts.bonding_curve ?? pump.accounts.bondingCurve,
              user = pump.accounts.user;
            if (
              curve &&
              user === d.user &&
              d.sol_amount !== undefined &&
              d.fee !== undefined &&
              d.creator_fee !== undefined
            ) {
              const amount = integer(d.sol_amount) - integer(d.fee) - integer(d.creator_fee);
              if (
                amount >= 0n &&
                !tx.events.some(
                  (e) =>
                    e.actionId === pump.id &&
                    e.asset.mint === 'SOL' &&
                    e.source === curve &&
                    e.target === user,
                )
              )
                emit({
                  path,
                  kind: 'transfer',
                  source: curve,
                  target: user,
                  asset: SOL,
                  amount: amount.toString(),
                  program,
                  actionId: pump.id,
                });
              const buyback = pump.accounts.buyback_fee_recipient;
              if (
                buyback &&
                d.buyback_fee &&
                integer(d.buyback_fee) > 0n &&
                !tx.events.some(
                  (e) => e.actionId === pump.id && e.asset.mint === 'SOL' && e.target === buyback,
                )
              )
                emit({
                  path,
                  kind: 'fee',
                  source: curve,
                  target: buyback,
                  asset: SOL,
                  amount: integer(d.buyback_fee).toString(),
                  program,
                  actionId: pump.id,
                });
            }
          }
          stack.push({ action, depth });
        }
      } catch (e) {
        tx.warnings.push(`Cannot decode ${spec.name} at ${path}: ${(e as Error).message}`);
      }
    }
    // Group legs by top-level invocation. A swap is collapsed only after matching its boundary flows.
    const parent = stack.find(
      (a) => a.action.kind === 'swap' || a.action.kind === 'bridge',
    )?.action;
    const operation = nonce.find((n) => n.path === path);
    if (operation) nonceWithdrawal(tx, operation);
    const info = parsed?.info;
    if (!info) continue;
    const type = parsed.type;
    if (program === SYSTEM) {
      if (type === 'transfer' || type === 'transferWithSeed')
        emit({
          path,
          kind: tips.includes(info.destination) ? 'tip' : 'transfer',
          source: info.source,
          target: info.destination,
          asset: SOL,
          amount: integer(info.lamports).toString(),
          program,
          actionId: parent?.id,
        });
      if (type === 'createAccount' || type === 'createAccountWithSeed')
        emit({
          path,
          kind: 'rent',
          source: info.source,
          target: info.newAccount,
          asset: SOL,
          amount: integer(info.lamports).toString(),
          program,
          actionId: parent?.id,
        });
    }
    if (program === TOKEN || program === TOKEN22) {
      const location = row.batchIndex == null ? { path } : { path, batchIndex: row.batchIndex };
      if (
        row.batchIndex != null &&
        ![
          'transfer',
          'transferChecked',
          'transferCheckedWithFee',
          'mintTo',
          'mintToChecked',
          'burn',
          'burnChecked',
          'closeAccount',
          'syncNative',
          'unwrapLamports',
          'initializeAccount',
          'initializeAccount2',
          'initializeAccount3',
          'initializeMint',
          'initializeMint2',
        ].includes(type)
      )
        tx.warnings.push(
          'Unparsed token batch item ' + (row.batchIndex + 1) + ' at ' + path + ' (' + type + ')',
        );
      if (type === 'transfer' || type === 'transferChecked' || type === 'transferCheckedWithFee') {
        const src = tokenInfo.get(info.source),
          dst = tokenInfo.get(info.destination);
        const a =
          src?.asset ??
          dst?.asset ??
          (info.mint && info.tokenAmount
            ? tokenAsset(info.mint, info.tokenAmount.decimals, program)
            : null);
        if (!a) {
          tx.warnings.push(`Missing mint/decimals at ${path}`);
          continue;
        }
        const amount = integer(info.amount ?? info.tokenAmount?.amount);
        const fee = integer(info.feeAmount?.amount ?? info.feeAmount ?? info.fee ?? 0);
        if (fee > amount) throw new Error('Token fee exceeds transfer');
        emit({
          ...location,
          kind: 'transfer',
          source: info.source,
          target: info.destination,
          sourceOwner: src?.owner,
          targetOwner: dst?.owner,
          asset: a,
          amount: (amount - fee).toString(),
          program,
          actionId: parent?.id,
        });
        if (fee)
          emit({
            ...location,
            kind: 'fee',
            source: info.source,
            target: `withheld:${info.destination}`,
            sourceOwner: src?.owner,
            asset: a,
            amount: fee.toString(),
            program,
            actionId: parent?.id,
          });
      }
      if (['mintTo', 'mintToChecked', 'burn', 'burnChecked'].includes(type)) {
        const minting = type.startsWith('mint'),
          account = info.account,
          known = tokenInfo.get(account),
          a =
            known?.asset ??
            (info.mint && info.tokenAmount
              ? tokenAsset(info.mint, info.tokenAmount.decimals, program)
              : null);
        if (!a) {
          tx.warnings.push(`Missing mint data at ${path}`);
          continue;
        }
        emit({
          ...location,
          kind: minting ? 'mint' : 'burn',
          source: minting ? 'system:mint' : account,
          target: minting ? account : 'system:burn',
          sourceOwner: minting ? undefined : known?.owner,
          targetOwner: minting ? known?.owner : undefined,
          asset: a,
          amount: integer(info.amount ?? info.tokenAmount.amount).toString(),
          program,
          actionId: parent?.id,
        });
      }
      if (type === 'closeAccount') {
        // The actual lamports at this instruction include earlier native movements.
        const b = tx.balances.find((x) => x.account === info.account && x.asset.mint === 'SOL');
        if (b) {
          let amount = BigInt(b.pre);
          for (const e of tx.events)
            if (e.asset.mint === 'SOL' || e.asset.mint === WSOL) {
              if (e.source === info.account) amount -= BigInt(e.amount);
              if (e.target === info.account) amount += BigInt(e.amount);
            }
          if (amount >= 0n)
            emit({
              ...location,
              kind: 'close',
              source: info.account,
              target: info.destination,
              asset: SOL,
              amount: amount.toString(),
              program,
              actionId: parent?.id,
            });
        }
      }
    }
    if (program === 'ComputeBudget111111111111111111111111111111') continue;
  }
  // Native wrapping is represented as a conversion only with a visible WSOL state change.
  for (const b of tx.balances.filter((b) => b.asset.mint === WSOL)) {
    const events = tx.events.filter((e) => e.asset.id === b.asset.id);
    const net = events.reduce(
      (n, e) =>
        n +
        (e.target === b.account ? BigInt(e.amount) : 0n) -
        (e.source === b.account ? BigInt(e.amount) : 0n),
      0n,
    );
    const delta = BigInt(b.post) - BigInt(b.pre) - net;
    const sync = instructions.find(
      (x) => x.ix.parsed?.type === 'syncNative' && x.ix.parsed.info.account === b.account,
    );
    const close = tx.events.find((e) => e.kind === 'close' && e.source === b.account);
    if (delta > 0n && sync) {
      emit({
        path: sync.path,
        kind: 'wrap',
        source: b.account,
        target: b.account,
        targetOwner: b.owner,
        asset: b.asset,
        amount: delta.toString(),
        program: TOKEN,
      });
    } else if (delta < 0n && close) {
      const principal = -delta;
      if (BigInt(close.amount) < principal)
        tx.warnings.push(`WSOL close backing cannot be reconciled on ${b.account}`);
      else {
        close.amount = (BigInt(close.amount) - principal).toString();
        emit({
          path: close.path,
          kind: 'unwrap',
          source: b.account,
          target: close.target,
          sourceOwner: b.owner,
          asset: b.asset,
          amount: principal.toString(),
          program: TOKEN,
        });
      }
    }
  }
  settleNative(tx, instructions);
  decodeNativeAdjustments(tx, raw);
  sortEvents(tx);
  for (const a of tx.actions) {
    a.eventIds = tx.events.filter((e) => e.actionId === a.id).map((e) => e.id);
    if (a.kind === 'swap') {
      const es = tx.events.filter((e) => e.actionId === a.id && e.kind === 'transfer');
      const candidates = [
        ...Object.entries(a.accounts)
          .filter(([k]) =>
            /^(user|user_transfer_authority|userTransferAuthority|owner|payer|token_authority|tokenAuthority)$/.test(
              k,
            ),
          )
          .map(([, v]) => v),
        keys[0],
      ];
      for (const owner of [...new Set(candidates)]) {
        const input = es.filter(
            (e) => (e.sourceOwner ?? e.source) === owner && (e.targetOwner ?? e.target) !== owner,
          ),
          output = es.filter(
            (e) => (e.targetOwner ?? e.target) === owner && (e.sourceOwner ?? e.source) !== owner,
          );
        if (
          input.length &&
          output.length &&
          new Set(input.map((e) => e.asset.id)).size === 1 &&
          new Set(output.map((e) => e.asset.id)).size === 1 &&
          input[0].asset.id !== output[0].asset.id
        ) {
          if (
            (a.protocol === 'Raydium AMM v4' || a.protocol === 'Saber StableSwap') &&
            (owner !== a.accounts.user ||
              input.some((e) => e.source !== a.accounts.user_source) ||
              output.some((e) => e.target !== a.accounts.user_destination))
          )
            continue;
          a.swap = { owner, input: input.map((e) => e.id), output: output.map((e) => e.id) };
          break;
        }
      }
      if (!a.swap && es.length)
        tx.warnings.push(`${a.protocol}: swap boundary is ambiguous; raw legs retained`);
    }
  }
  reconcile(tx);
  decodeOkxSwap(tx, raw);
  decodePoolSwaps(tx, raw);
  verifyJupiter(tx, raw);
  verifyLotFills(tx, raw);
  decodeMovementEvidence(tx, raw);
  return tx;
}

function instructionRows(raw: any) {
  const msg = raw.transaction.message,
    m = raw.meta;
  const instructions: { ix: any; path: string; top: number; batchIndex?: number }[] = [];
  function add(ix: any, path: string, top: number) {
    const key = msg.accountKeys[ix.programIdIndex];
    const program = ix.programId ?? key?.pubkey ?? key;
    if (ix.parsed?.type !== 'batch' || ![TOKEN, TOKEN22].includes(program)) {
      instructions.push({ ix, path, top });
      return;
    }
    const children = ix.parsed.info?.instructions;
    if (!Array.isArray(children)) throw new Error('Invalid token batch at ' + path);
    children.forEach((parsed: any, batchIndex: number) => {
      if (!parsed?.type || parsed.type === 'batch' || !parsed.info)
        throw new Error('Invalid token batch item at ' + path + ' / ' + batchIndex);
      instructions.push({
        ix: { programId: program, stackHeight: ix.stackHeight, parsed },
        path,
        top,
        batchIndex,
      });
    });
  }
  (msg.instructions ?? []).forEach((ix: any, i: number) => {
    add(ix, String(i), i);
    for (const [j, inner] of (
      m.innerInstructions?.find((x: any) => x.index === i)?.instructions ?? []
    ).entries())
      add(inner, `${i}.${j}`, i);
  });

  return instructions;
}
function sortEvents(tx: NormalizedTransaction) {
  tx.events.sort((a, b) => {
    const path = (e: Event) => (e.path === 'fee' ? [-1] : e.path.split('.').map(Number));
    const x = path(a),
      y = path(b);
    return (
      x[0] - y[0] ||
      (x[1] ?? -1) - (y[1] ?? -1) ||
      (a.batchIndex ?? -1) - (b.batchIndex ?? -1) ||
      a.ordinal - b.ordinal
    );
  });
  tx.events.forEach((e, i) => (e.ordinal = i));
}
function reconcile(tx: NormalizedTransaction) {
  // Reconciliation never invents a counterparty for a residual delta.
  for (const b of tx.balances) {
    let net = 0n;
    for (const e of tx.events)
      if (e.asset.id === b.asset.id && e.kind !== 'unwrap') {
        if (e.kind === 'wrap') {
          if (e.target === b.account) net += BigInt(e.amount);
          continue;
        }
        if (e.source === b.account) net -= BigInt(e.amount);
        if (e.target === b.account) net += BigInt(e.amount);
      }
    if (b.asset.mint === WSOL)
      for (const e of tx.events)
        if (e.kind === 'unwrap' && e.source === b.account) net -= BigInt(e.amount);
    if (b.asset.mint === 'SOL')
      for (const e of tx.events)
        if (e.asset.mint === WSOL && e.kind !== 'wrap') {
          if (e.source === b.account) net -= BigInt(e.amount);
          if (e.target === b.account) net += BigInt(e.amount);
        }
    const residual = BigInt(b.post) - BigInt(b.pre) - net;
    if (residual !== 0n)
      tx.warnings.push(`Unexplained ${b.asset.symbol} delta ${residual} on ${b.account}`);
  }
}
function recheck(tx: NormalizedTransaction) {
  sortEvents(tx);
  tx.warnings = tx.warnings.filter((w) => !/^Unexplained .+ delta -?\d+ on /.test(w));
  reconcile(tx);
}
export function applyTransferFees(
  tx: NormalizedTransaction,
  schedules: NonNullable<NormalizedTransaction['transferFeeSchedules']>,
) {
  if (splitWithheld(tx, schedules)) recheck(tx);
}
// Saved snapshots keep their event identifiers and are upgraded only against
// their original, hash-checked evidence.
export function upgradePoolSwaps(
  tx: NormalizedTransaction,
  raw: any,
  registry?: { programs: ProgramSpec[]; tips: string[] },
) {
  const rows = instructionRows(raw);
  const nonce = nonceOperations(raw, accountKeys(raw), rows);
  if (nonce.length) tx.nonce = nonce;
  if (tx.failed) {
    tx.poolDecoderVersion = poolDecoderVersion;
    return;
  }
  let withdrawn = false;
  for (const operation of nonce) if (nonceWithdrawal(tx, operation)) withdrawn = true;
  if (withdrawn) sortEvents(tx);
  // A missed token batch changes accounting itself, including the owning
  // action and any native close. Replay from the verified original in that case.
  if (rows.some((r) => r.batchIndex != null) && !tx.events.some((e) => e.batchIndex != null)) {
    if (!registry) throw new Error('Token batch replay requires the program registry');
    const fresh = normalize(raw, registry.programs, registry.tips, tx.source);
    if (tx.transferFeeSchedules) applyTransferFees(fresh, tx.transferFeeSchedules);
    const byId = new Map(fresh.events.map((e) => [e.id, e]));
    for (const old of tx.events) {
      const next = byId.get(old.id);
      if (
        !next ||
        old.source !== next.source ||
        old.target !== next.target ||
        old.asset.id !== next.asset.id ||
        old.kind !== next.kind
      )
        throw new Error('Cannot preserve saved transfer ' + old.id + ' during token batch replay');
    }
    const assets = new Map([...tx.balances, ...tx.events].map((x) => [x.asset.id, x.asset]));
    for (const x of [...fresh.balances, ...fresh.events])
      x.asset = assets.get(x.asset.id) ?? x.asset;
    for (const e of fresh.events) e.transactionIndex = tx.index;
    Object.assign(tx, {
      events: fresh.events,
      actions: fresh.actions,
      balances: fresh.balances,
      warnings: fresh.warnings,
      poolDecoderVersion: fresh.poolDecoderVersion,
    });
    return;
  }
  const settled = settleNative(tx, rows);
  if (decodeNativeAdjustments(tx, raw) || settled || withdrawn) {
    recheck(tx);
  }
  decodePoolSwaps(tx, raw);
  verifyJupiter(tx, raw);
  verifyLotFills(tx, raw);
}

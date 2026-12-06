export type Model = 'LIFO' | 'FIFO' | 'HAIRCUT';
export type Kind =
  | 'transfer'
  | 'fee'
  | 'tip'
  | 'mint'
  | 'burn'
  | 'rent'
  | 'close'
  | 'wrap'
  | 'unwrap'
  | 'adjustment';
export interface Asset {
  id: string;
  mint: string;
  program: string;
  decimals: number;
  symbol: string;
  name?: string;
  symbolSource?: string;
  gecko?: {
    source: 'CoinGecko' | 'GeckoTerminal';
    coinId?: string;
    image?: string;
    symbol: string;
    name?: string;
  };
}
export interface Event {
  /** Instruction evidence for this individual movement. Never inferred from the signer count. */
  movementEvidence?: {
    role:
      | 'collateral-deposit'
      | 'collateral-withdraw'
      | 'lending-borrow'
      | 'lending-repay'
      | 'multisig-execution'
      | 'staking-deposit';
    instruction: string;
    path: string;
    source: string;
    address?: string;
    multisigConfig?: string;
  }[];
  id: string;
  signature: string;
  slot: number;
  transactionIndex: number | null;
  time: number | null;
  ordinal: number;
  path: string;
  batchIndex?: number;
  kind: Kind;
  source: string;
  target: string;
  sourceOwner?: string;
  targetOwner?: string;
  asset: Asset;
  amount: string;
  program: string;
  actionId?: string;
  evidence: string;
  warning?: string;
}
export interface Balance {
  account: string;
  owner?: string;
  asset: Asset;
  pre: string;
  post: string;
}
export function instructionKey(e: Pick<Event, 'path' | 'batchIndex'>) {
  return e.batchIndex == null ? e.path : e.path + '/' + e.batchIndex;
}
export interface ZeroExecution {
  path: string;
  report: string;
  market: string;
  input: string;
  output: string;
}
interface JupiterAmounts {
  path: string;
  index: number;
  inputMint: string;
  outputMint: string;
  inputAmount: string;
  outputAmount: string;
}
export interface Action {
  zeroExecutions?: ZeroExecution[];
  /** Exclusive inner instruction index for this CPI subtree, when stack heights are available. */
  innerEnd?: number;
  id: string;
  signature: string;
  path: string;
  protocol: string;
  program: string;
  kind: 'swap' | 'bridge' | 'program';
  instruction: string;
  accounts: Record<string, string>;
  args: Record<string, unknown>;
  eventIds: string[];
  source: string;
  bridge?: {
    mode: string;
    destination?: string;
    recipient?: string;
    status: 'source-executed';
    message?: string;
  };
  swap?: { input: string[]; output: string[]; owner: string };
  /** One executed venue leg. A quote maker or staking account has no DEX pool chart. */
  poolSwap?: {
    input: string;
    output: string;
    fees?: string[];
    hostRebate?: string;
    cashback?: { transfer: string; eventPath: string; accumulator: string };
    lotFill?: import('./lot-fills.js').LotFill;
    bookBudget?: import('./lot-fills.js').BookBudget;
    /** Strict evidence requires the entire plan and execution record. */
    jupiterEvent?: JupiterAmounts & { variant: string };
    /** One execution report for several adjacent fills. Totals apply to the whole group. */
    aggregateEvent?: JupiterAmounts & {
      variant: string;
      paths: string[];
      reportedProgram: string;
      routerPath: string;
      stepIndex: number;
    };
    /** An independently decoded event without a verified route plan. */
    executionOnly?: JupiterAmounts;
    inferred?: boolean;
  } & (
    | { pool: string; settlement?: never }
    | {
        pool: null;
        settlement: {
          kind: 'rfq' | 'stake-deposit' | 'stake-withdraw' | 'lend-redeem' | 'hylo-exchange';
          address: string;
          retained?: { amount: string; account: string };
        };
      }
  );
}
export type TransferFeeRate = { epoch: number; maximumFee: string; transferFeeBasisPoints: number };
export type TransferFeeSchedule = {
  slot: number;
  owner: string;
  older: TransferFeeRate;
  newer: TransferFeeRate;
};
export interface NormalizedTransaction {
  nonce?: import('./nonce.js').NonceOperation[];
  transferFeeSchedules?: Record<string, TransferFeeSchedule>;
  poolDecoderVersion?: number;
  /** Retired synthetic fee ID to the separately recorded on-chain payment. */
  replacedFees?: Record<string, string>;
  movementDecoderVersion?: number;
  initializedMints?: string[];
  instructionPrograms?: string[];
  programMessage?: string;
  evidenceId?: string;
  signature: string;
  slot: number;
  index: number | null;
  time: number | null;
  version: string | number;
  failed: boolean;
  fee: string;
  priorityFee: string | null;
  computeUnits: number | null;
  events: Event[];
  balances: Balance[];
  actions: Action[];
  warnings: string[];
  source: string;
  fetchedAt: string;
  hash: string;
}
export interface HistoryInterval {
  address: string;
  fromSlot: number;
  toSlot: number;
}
export interface HistoryComparison {
  rootEventId: string;
  rootAmount: string;
  firstRevision: number;
  lastRevision: number;
  before: Record<Model, string>;
  after: Record<Model, string>;
  added: string[];
}
export interface Coverage extends HistoryInterval {
  afterOutput?: string;
  comparison?: HistoryComparison;
  scope?: 'slot-interval' | 'research-window';
  checkedForEvent?: string;
  provider?: 'helius' | 'rpc';
  fromTime?: number;
  toTime?: number;
  status: 'complete' | 'partial';
  reason: string;
  cursor?: string;
  transactions: number;
}
export interface Price {
  mint: string;
  price: number | null;
  observedAt: number | null;
  requestedAt: number;
  source: string;
  status: 'available' | 'stale' | 'unavailable';
}
export interface Label {
  catalogRole?: string;
  references?: { label: string; role: string; source: string }[];
  address: string;
  label: string;
  category: 'wallet' | 'cex' | 'program' | 'bridge' | 'tip';
  source: string;
  updatedAt: string;
}
export interface Group {
  id: string;
  kind: 'coordination';
  status: 'inferred';
  addresses: string[];
  signatures: string[];
  reasons: string[];
}
export const noteColors = ['Gold', 'Blue', 'Mint', 'Violet', 'Rose'] as const;
export interface CanvasNote {
  color?: (typeof noteColors)[number];
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  anchor?: string;
  kind: 'Observation' | 'Model estimate' | 'Hypothesis';
  commentId?: string;
}
export interface ViewSettings {
  canvasNotes?: CanvasNote[];
  manualGroups?: { id: string; name: string; members: string[] }[];

  walletAddress?: string;
  minimumUsd?: number;
  showUnpriced?: boolean;
  aggregateHours?: number;
  showFees?: boolean;
  showNoiseLabels?: boolean;
  hideTips?: boolean;
  hiddenTransactions?: string[];
  contextEventIds?: string[];
  focusEvents?: string[];
  /** Explicitly opened swap routes layered onto a filtered investigation. */
  marketEvents?: string[];
  pinnedEvents?: string[];
  reverseLedgers?: import('./reverse-amounts.js').Ledger[];
  reverseTrace?: import('./reverse-trace.js').ReverseRun;
  connectionPath?: string[];
  comparisonInputs?: string[];
  showContext?: boolean;
  showFocusContext?: boolean;
  groupOwners: boolean;
  collapseSwaps: boolean;
  showGroups: boolean;
  dust: string;
  asset: string;
  hidden: string[];
  positions: Record<string, { x: number; y: number }>;
  theme: 'light' | 'dark';
}
export const calculationVersion = 'stria-allocation/4';
export interface OriginChange {
  eventId: string;
  amount: string;
  revision: number;
}
export interface AuthorEvidence {
  investigation: string;
  revision: number;
  calculation: string;
  coverage: Coverage[];
}
export interface Snapshot {
  savedAt?: string;
  calculationVersion?: string;
  originHistory?: OriginChange[];
  authorEvidence?: AuthorEvidence[];
  chainflipPayouts?: ChainflipUsdcPayout[];
  addressWarnings?: import('./address-warnings.js').WarningIndex;
  schemaVersion: 1;
  id: string;
  revision: number;
  title: string;
  createdAt: string;
  network: 'mainnet-beta';
  rootEventId: string | null;
  rootAmount: string;
  model: Model;
  transactions: NormalizedTransaction[];
  coverage: Coverage[];
  labels: Label[];
  prices: Price[];
  groups: Group[];
  comments: {
    kind?: 'Observation' | 'Model estimate' | 'Hypothesis';
    id: string;
    eventId: string | null;
    text: string;
    createdAt: string;
  }[];
  view: ViewSettings;
  cutoffSlot: number;
  days: number;
  funding?: {
    address: string;
    event: Event | null;
    scanned: number;
    cursor?: string;
    complete: boolean;
    source: string;
  }[];
}
export interface Allocation {
  swapInput?: boolean;
  /** The internal zero prevents onward propagation. No numerical estimate is available. */
  unavailable?: boolean;
  eventId: string;
  amount: string;
  status: 'calculated' | 'uncertain';
  historyGap?: HistoryInterval;
  reason?: string;
}
export interface TraceResult {
  unlocated?: { account: string; asset: Asset; amount: string; signature: string }[];
  allocations: Record<string, Allocation>;
  balances: { account: string; asset: Asset; total: string; tracked: string; uncertain: boolean }[];
  warnings: string[];
}
// Count transfers between wallets; a direct transfer is one hop.
export const defaultTraceDepth = 3;
export const maxTraceDepth = 9;
export const defaults: ViewSettings = {
  groupOwners: true,
  collapseSwaps: true,
  showGroups: false,
  dust: '0',
  asset: '',
  hidden: [],
  positions: {},
  theme: 'dark',
};
export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const WSOL = 'So11111111111111111111111111111111111111112';
export const SOL: Asset = {
  id: 'mainnet:SOL',
  mint: 'SOL',
  program: SYSTEM,
  decimals: 9,
  symbol: 'SOL',
};
export const assetKey = (a: string, b: Asset) => `${a}|${b.id}`;
export function formatAmount(raw: string, decimals: number, precision = 6): string {
  const n = BigInt(raw),
    sign = n < 0n ? '-' : '',
    abs = n < 0n ? -n : n,
    p = 10n ** BigInt(decimals);
  const fraction = (abs % p).toString().padStart(decimals, '0');
  const digits =
    abs > 0n && abs < p ? Math.max(precision, fraction.search(/[1-9]/) + 1) : precision;
  const frac = fraction.slice(0, digits).replace(/0+$/, '');
  return sign + (abs / p).toLocaleString('en-US') + (frac ? '.' + frac : '');
}
export function parseAmount(text: string, decimals: number): string {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('Enter a positive decimal amount');
  const [whole, frac = ''] = text.split('.');
  if (frac.length > decimals) throw new Error(`Asset supports ${decimals} decimals`);
  return (
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(frac.padEnd(decimals, '0') || '0')
  ).toString();
}
export const short = (s: string, n = 5) =>
  s.length > n * 2 + 3 ? s.slice(0, n) + '…' + s.slice(-n) : s;
export const ordered = (txs: NormalizedTransaction[]) =>
  [...txs].sort(
    (a, b) =>
      a.slot - b.slot || (a.index ?? 0) - (b.index ?? 0) || a.signature.localeCompare(b.signature),
  );
export interface ChainflipUsdcPayout {
  signature: string;
  deposit: string;
  input: string;
  swapId: string;
  destination: string;
  tx: string;
  output: string;
  sweepSignature: string;
  vault: string;
  swept: string;
}

export function walletWindowFor(s: Snapshot): Coverage | undefined {
  const address = s.view.walletAddress;
  if (!address) return;
  const first = s.coverage[0];
  if (first?.address === address) return first;
  if (s.authorEvidence?.length)
    return {
      address,
      fromSlot: 0,
      toSlot: s.cutoffSlot,
      status: 'partial',
      reason: 'Imported records. Provider pagination is unavailable for this file.',
      transactions: s.transactions.length,
    };
}

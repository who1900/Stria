import { poolReference, replayWithHistory } from './pool-reference.js';
import { execution } from '../../packages/core/execution-price.js';
import { extendLedgers } from './reverse-amounts.js';
import { ledgersSchema } from '../../packages/core/reverse-amounts.js';
import { reversePage } from './reverse-page.js';
import {
  maxConnectionIntermediaries,
  defaultConnectionIntermediaries,
} from '../../packages/core/connections.js';
import { historyCandidates } from './connection-history.js';
import { tokenMarket } from './token-market.js';
import { tokenImage } from './token-image.js';
import { resolveTokenSymbols } from './token-metadata.js';
import {
  decodedSales,
  upstreamTransfers,
  receiptOutflows,
} from '../../packages/core/sale-alerts.js';
import { poolMovements, withdrawalWindow } from '../../packages/core/liquidity.js';
import { matchedWarnings, reputationInfo, scheduleReputationRefresh } from './reputation.js';
import { transactionAddresses } from './address-catalog.js';
import { catalogLabels, catalogSize, transactionLabels } from './address-catalog.js';
import { receipt } from './bridge-receipt.js';
import { checkNonce } from './nonce-check.js';
import { knownAccounts } from '../../packages/core/entities.js';
import { replayEvidence } from '../../packages/core/evidence-steps.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { installActivity } from './activity.js';
import staticFiles from '@fastify/static';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { constants as zlib, createBrotliCompress, createGzip } from 'node:zlib';
import { journalCodec, packJournalPage } from '../../packages/core/journal.js';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import bs58 from 'bs58';
import { config } from './config.js';
import {
  db,
  migrate,
  getTrace as readTrace,
  getCaseOpening,
  saveTrace,
  uid,
  ensurePoolSwaps as upgradeMarkets,
} from './store.js';
import { firstOwnerHistorySlot, Provider, registry } from './provider.js';
import {
  supplement,
  advanceReverse,
  beginReverse,
  boundary,
  reverseOptions,
  reverseSchema,
  resumeOlder,
} from '../../packages/core/reverse-trace.js';
import { earliestFunding } from './earliest-funding.js';
import {
  openingBalance,
  priorCredits,
  type SourcePage,
} from '../../packages/core/asset-sources.js';
import { linkedReceipts, marketRoutes } from '../../packages/core/market-route.js';
import { historyAddress, marketFocus } from '../../packages/core/market-focus.js';
import { boss, startQueue } from './queue.js';
import { calculate, coordination } from '../../packages/core/trace.js';
import { normalize, applyTransferFees } from '../../packages/core/normalize.js';
import { evidenceHash } from '../../packages/core/evidence.js';
import { parseSearch } from '../../packages/core/search.js';
import { modelAllocations } from '../../packages/core/incidents.js';
import {
  walletWindowFor,
  calculationVersion,
  noteColors,
  defaultTraceDepth,
  maxTraceDepth,
  defaults,
  type Model,
  type Snapshot,
} from '../../packages/core/types.js';
import { needsPoolSwaps } from '../../packages/core/pool-swaps.js';
import { alignNativeOrigin } from '../../packages/core/native-settlement.js';
import { alignWithheldOrigin } from '../../packages/core/transfer-fees.js';
async function ensurePoolSwaps(transactions: Snapshot['transactions']) {
  await upgradeMarkets(transactions);
  await new Provider(12).transferFees(transactions);
}
// Keep opening, tracing, saving and evidence export on the same decoded amounts.
// Large maps only need the visible route and the selected origin upgraded here.
// Other historical transactions are still decoded on demand in the inspector.
async function getTrace(...args: Parameters<typeof readTrace>) {
  const s = await readTrace(...args);
  const ids = new Set([
    s.rootEventId,
    ...(s.view.focusEvents ?? []),
    ...(s.view.marketEvents ?? []),
    ...(s.view.pinnedEvents ?? []),
  ]);
  const visible =
    s.transactions.length === 1
      ? s.transactions
      : s.transactions.filter((t) => t.events.some((e) => ids.has(e.id)));
  const old = visible.filter(needsPoolSwaps);
  if (old.length) {
    await ensurePoolSwaps(old);
    alignNativeOrigin(s, old);
    alignWithheldOrigin(s, old);
  }
  return s;
}
const feeRate = z.object({
  epoch: z.number().int().nonnegative(),
  maximumFee: z.string().regex(/^\d{1,20}$/),
  transferFeeBasisPoints: z.number().int().min(0).max(10000),
});
const app = Fastify({
  trustProxy: process.env.STRIA_TRUSTED_PROXY || false,
  logger: {
    level: 'warn',
    redact: ['req.headers.cookie', 'req.headers.authorization', 'body.password'],
  },
  bodyLimit: 64 * 1024 * 1024,
});
const workspaces = new WeakMap<FastifyRequest, string | null>();
const workspace = (req: FastifyRequest) => {
  if (!workspaces.has(req)) throw fail('Workspace session required', 401);
  return workspaces.get(req) ?? null;
};
const startedAt = new Date().toISOString();
await app.register(cookie);
// Static app files must still load when a workspace exhausts its API budget.
app.addHook('onRoute', (route) => {
  if (route.url === '/*') route.config = { ...route.config, rateLimit: false };
});
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await migrate();
await startQueue();
if (
  (!['127.0.0.1', 'localhost', '::1'].includes(config.host) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(config.publicUrl).hostname)) &&
  !config.guestAccess &&
  config.password.length < 16
)
  throw new Error('Set STRIA_PASSWORD (at least 16 characters) before non-loopback binding');
const token = () => randomBytes(32).toString('hex');
const fail = (message: string, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
const pubkey = z.string().refine((v) => {
  try {
    return bs58.decode(v).length === 32;
  } catch {
    return false;
  }
}, 'Invalid Solana address');
const signature = z.string().refine((v) => {
  try {
    return bs58.decode(v).length === 64;
  } catch {
    return false;
  }
}, 'Invalid transaction signature');
const viewSchema = z.object({
  canvasNotes: z
    .array(
      z.object({
        id: z.string().max(100),
        text: z.string().max(4000),
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().min(140).max(1200),
        height: z.number().min(70).max(1400),
        anchor: z.string().max(300).optional(),
        color: z.enum(noteColors).optional(),
        kind: z.enum(['Observation', 'Model estimate', 'Hypothesis']),
        commentId: z.string().max(100).optional(),
      }),
    )
    .max(1000)
    .optional(),
  manualGroups: z
    .array(
      z.object({
        id: z.string().regex(/^group:[a-zA-Z0-9-]+$/),
        name: z.string().trim().min(1).max(100),
        members: z.array(pubkey).min(2).max(2000),
      }),
    )
    .max(500)
    .optional(),

  walletAddress: pubkey.optional(),
  minimumUsd: z.number().finite().nonnegative().optional(),
  showUnpriced: z.boolean().optional(),
  aggregateHours: z.number().int().min(0).max(8760).optional(),
  showFees: z.boolean().optional(),
  showNoiseLabels: z.boolean().optional(),
  hideTips: z.boolean().optional(),
  hiddenTransactions: z.array(signature).max(20000).optional(),
  contextEventIds: z.array(z.string().max(256)).max(100000).optional(),
  connectionPath: z.array(z.string().max(256)).max(20000).optional(),
  focusEvents: z.array(z.string().max(256)).max(20000).optional(),
  reverseLedgers: ledgersSchema.optional(),
  reverseTrace: reverseSchema.optional(),
  pinnedEvents: z.array(z.string().max(256)).max(20000).optional(),
  marketEvents: z.array(z.string().max(256)).max(20000).optional(),
  comparisonInputs: z.array(z.string().max(256)).max(12).optional(),
  showContext: z.boolean().optional(),
  showFocusContext: z.boolean().optional(),
  groupOwners: z.boolean(),
  collapseSwaps: z.boolean(),
  showGroups: z.boolean(),
  dust: z.string().regex(/^\d+(\.\d+)?$/),
  asset: z.string(),
  hidden: z.array(z.string()).max(2000),
  positions: z.record(z.string(), z.object({ x: z.number().finite(), y: z.number().finite() })),
  theme: z.enum(['light', 'dark']),
});
const httpUrl = z
  .string()
  .max(500)
  .url()
  .refine((v) => ['http:', 'https:'].includes(new URL(v).protocol), 'Use an HTTP(S) source URL');
app.setErrorHandler((error: any, _req, reply) => {
  reply.code(error.statusCode ?? (error instanceof z.ZodError ? 400 : 500)).send({
    error:
      error instanceof z.ZodError
        ? error.issues.map((i: any) => i.message).join('; ')
        : String(error.message).replaceAll(config.helius || '\0', '[redacted]'),
  });
});
app.addHook('onRequest', async (req, reply) => {
  const allowedHosts = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    new URL(config.publicUrl).hostname,
    ...(process.env.RENDER_URL ? [new URL(process.env.RENDER_URL).hostname] : []),
  ]);
  if (!allowedHosts.has(req.hostname)) throw fail('Host not allowed', 403);
  reply.header(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  reply
    .header('Referrer-Policy', 'no-referrer')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin) {
      const allowed = [
        config.publicUrl,
        'http://localhost:4311',
        'http://127.0.0.1:4311',
        `http://127.0.0.1:${config.port}`,
      ];
      if (!allowed.includes(origin)) throw fail('Cross-origin write rejected', 403);
    }
  }
  const path = req.routeOptions.url ?? req.url.split('?')[0];
  if (
    !path.startsWith('/api/') ||
    path === '/api/activity' ||
    path.startsWith('/api/admin/') ||
    path === '/api/session' ||
    path === '/api/health' ||
    path.startsWith('/api/public/') ||
    path.startsWith('/api/render/')
  )
    return;
  const session = req.cookies.stria_session;
  const row =
    session &&
    (
      await db.query('SELECT workspace FROM sessions WHERE token=$1 AND expires_at>now()', [
        session,
      ])
    ).rows[0];
  if (!row) throw fail('Workspace session required', 401);
  workspaces.set(req, row.workspace);
  const resource = path.split('/')[2];
  const params = req.params as { id?: string; token?: string };
  const lookup: Record<string, string> = {
    traces: 'SELECT 1 FROM traces WHERE id=$1 AND workspace IS NOT DISTINCT FROM $2',
    jobs: 'SELECT 1 FROM jobs r JOIN traces t ON t.id=r.trace_id WHERE r.id=$1 AND t.workspace IS NOT DISTINCT FROM $2',
    artifacts:
      'SELECT 1 FROM artifacts r JOIN traces t ON t.id=r.trace_id WHERE r.id=$1 AND t.workspace IS NOT DISTINCT FROM $2',
    shares:
      'SELECT 1 FROM shares r JOIN traces t ON t.id=r.trace_id WHERE r.token=$1 AND t.workspace IS NOT DISTINCT FROM $2',
  };
  if (
    lookup[resource] &&
    (params.id || params.token) &&
    !(await db.query(lookup[resource], [params.id ?? params.token, row.workspace])).rowCount
  )
    throw fail('Investigation not found', 404);
});
await installActivity(app, db, config.publicUrl.startsWith('https:'));
app.get('/api/address-catalog/:address', async (req) => {
  const { address } = z.object({ address: pubkey }).parse(req.params);
  return {
    address,
    labels: catalogLabels(address),
    warnings: matchedWarnings([address])[address] ?? [],
  };
});
const readBudget = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
app.get(
  '/api/public/token-image',
  { config: { rateLimit: { max: 360, timeWindow: '1 minute' } } },
  async (req, reply) => {
    const image = await tokenImage((req.query as { url?: string }).url);
    if (!image) return reply.code(404).send();
    return reply
      .header('Cache-Control', 'public, max-age=86400')
      .type(image.type)
      .send(image.bytes);
  },
);
app.get('/api/health', readBudget, async (req) => ({
  sessionActive: !!(
    req.cookies.stria_session &&
    (
      await db.query('SELECT 1 FROM sessions WHERE token=$1 AND expires_at>now()', [
        req.cookies.stria_session,
      ])
    ).rowCount
  ),
  startedAt,
  release: process.env.STRIA_RELEASE ?? 'development',
  catalogAddresses: catalogSize,
  reputation: reputationInfo(),
  ok: !!(await db.query('SELECT 1')).rowCount,
  network: 'mainnet-beta',
  provider: config.helius ? 'Helius' : 'Public RPC',
  programs: registry.programs.map((p) => ({
    name: p.name,
    address: p.address,
    category: p.category,
    source: p.source,
  })),
  passwordRequired: !!config.password && !config.guestAccess,
}));
app.post(
  '/api/session',
  { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
  async (req, reply) => {
    const { password } = z.object({ password: z.string().optional() }).parse(req.body ?? {});
    const guest = config.guestAccess && password === undefined;
    if (
      guest &&
      req.cookies.stria_session &&
      (
        await db.query('SELECT 1 FROM sessions WHERE token=$1 AND expires_at>now()', [
          req.cookies.stria_session,
        ])
      ).rowCount
    )
      return { ok: true };
    if (!guest && config.password) {
      const a = createHash('sha256')
          .update(password ?? '')
          .digest(),
        b = createHash('sha256').update(config.password).digest();
      if (!timingSafeEqual(a, b)) throw fail('Incorrect password', 401);
    } else if (!guest && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip))
      throw fail('Local access only', 403);
    const value = token();
    await db.query(
      'INSERT INTO sessions(token,expires_at,workspace) VALUES($1,now()+make_interval(days => $2),$3)',
      [value, guest ? 365 : 7, guest ? uid() : null],
    );
    reply.setCookie('stria_session', value, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.publicUrl.startsWith('https:'),
      path: '/',
      maxAge: guest ? 31536000 : 604800,
    });
    return { ok: true };
  },
);
app.get(
  '/api/traces',
  async (req) =>
    (
      await db.query(
        'SELECT id,title,latest,created_at,trashed_at FROM traces WHERE workspace IS NOT DISTINCT FROM $1 ORDER BY created_at DESC LIMIT 100',
        [workspace(req)],
      )
    ).rows,
);
app.post('/api/traces/:id/copy', async (req) => {
  const s = await getTrace((req.params as { id: string }).id);
  const copy = await saveTrace(
    {
      ...s,
      id: uid(),
      revision: 0,
      createdAt: new Date().toISOString(),
      title: s.title.slice(0, 110) + ' - copy',
    },
    0,
    workspace(req),
  );
  return { id: copy.id };
});
app.post('/api/traces/:id/trash', async (req) => {
  const { trash } = z.object({ trash: z.boolean() }).parse(req.body);
  await db.query('UPDATE traces SET trashed_at=CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1', [
    (req.params as { id: string }).id,
    trash,
  ]);
  return { ok: true };
});
app.get('/api/traces/:id', readBudget, async (req) => {
  const { id } = req.params as any;
  const rev = (req.query as any).revision;
  const s = await getTrace(id, rev ? Number(rev) : undefined);
  return { snapshot: s, result: calculate(s) };
});
app.get('/api/traces/:id/opening', readBudget, async (req, reply) => {
  reply.header('Cache-Control', 'private, no-store');
  return getCaseOpening((req.params as { id: string }).id);
});
async function sendJournal(
  req: FastifyRequest,
  reply: FastifyReply,
  id: string,
  sharedRevision?: number,
) {
  const { revision, offset, codec } = z
    .object({
      revision: z.coerce.number().int().positive(),
      offset: z.coerce.number().int().nonnegative().default(0),
      codec: z.literal(journalCodec).optional(),
    })
    .parse(req.query);
  if (sharedRevision !== undefined && revision !== sharedRevision)
    throw fail('This link opens only its saved revision.', 404);
  const started = performance.now();
  const { transactions, ...metadata } = await getTrace(
    id,
    revision,
    sharedRevision === undefined,
    'saved',
  );
  if (offset > transactions.length) throw fail('Journal offset exceeds the saved revision', 416);
  function* records() {
    yield JSON.stringify({ metadata, total: transactions.length, offset }) + '\n';
    for (let i = offset; i < transactions.length; i += 64) {
      const page = transactions.slice(i, i + 64);
      yield (
        JSON.stringify(codec ? packJournalPage(page, i) : { offset: i, transactions: page }) + '\n'
      );
    }
    yield JSON.stringify({ complete: true, total: transactions.length }) + '\n';
  }
  reply
    .header('Server-Timing', 'snapshot;dur=' + Math.round(performance.now() - started))
    .header('Cache-Control', 'private, no-store')
    .header('X-Accel-Buffering', 'no')
    .header('Vary', 'Accept-Encoding')
    .type('application/x-ndjson');
  const data = Readable.from(records());
  const qualities = new Map(
    (req.headers['accept-encoding'] ?? '')
      .toLowerCase()
      .split(',')
      .map((entry) => {
        const [coding, weight] = entry.split(';').map((field) => field.trim());
        return [
          coding,
          weight === undefined ? 1 : Number(weight.replace(/^q\s*=\s*/, '')),
        ] as const;
      }),
  );
  const quality = (coding: string) => qualities.get(coding) ?? qualities.get('*') ?? 0;
  const br = quality('br'),
    gzip = quality('gzip'),
    identity = qualities.get('identity') ?? 0;
  if (br > 0 && br >= gzip && br >= identity) {
    reply.header('Content-Encoding', 'br');
    return reply.send(
      data.compose(createBrotliCompress({ params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } })),
    );
  }
  if (gzip > 0 && gzip >= identity) {
    reply.header('Content-Encoding', 'gzip');
    return reply.send(data.compose(createGzip()));
  }
  return reply.send(data);
}
app.get('/api/traces/:id/journal', readBudget, async (req, reply) =>
  sendJournal(req, reply, (req.params as { id: string }).id),
);
app.get(
  '/api/traces/:id/revisions',
  async (req) =>
    (
      await db.query(
        'SELECT revision,created_at FROM revisions WHERE trace_id=$1 ORDER BY revision DESC LIMIT 100',
        [(req.params as any).id],
      )
    ).rows,
);
app.get(
  '/api/traces/:id/bridge-receipt',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  async (req) => {
    const s = await getTrace((req.params as { id: string }).id);
    const q = z.object({ action: z.string().max(200) }).parse(req.query);
    const action = s.transactions
      .filter((t) => !t.failed)
      .flatMap((t) => t.actions)
      .find((a) => a.id === q.action && a.bridge && a.protocol === 'deBridge DLN');
    if (!action) throw fail('Bridge instruction not found', 404);
    try {
      return await receipt(action);
    } catch (err) {
      throw fail((err as Error).message, 502);
    }
  },
);
app.get('/api/traces/:id/bundle', async (req) => {
  const { revision } = z
    .object({ revision: z.coerce.number().int().positive().optional() })
    .parse(req.query);
  const s = await getTrace((req.params as any).id, revision);
  const live = s.transactions
    .filter((tx) => !tx.source.startsWith('User-imported'))
    .map((tx) => tx.signature);
  const rawBySig = new Map(
    (
      await db.query('SELECT signature,payload FROM raw_transactions WHERE signature=ANY($1)', [
        live,
      ])
    ).rows.map((v) => [v.signature, v.payload]),
  );
  const parserBySig = new Map(
    (
      await db.query('SELECT signature,payload FROM parsed_evidence WHERE signature=ANY($1)', [
        live,
      ])
    ).rows.map((v) => [v.signature, v.payload]),
  );
  const imports = s.transactions
    .filter((tx) => tx.source.startsWith('User-imported'))
    .map((t) => t.evidenceId ?? t.hash);
  const imported = new Map(
    (
      await db.query('SELECT hash,payload,parsed FROM imported_evidence WHERE hash=ANY($1)', [
        imports,
      ])
    ).rows.map((v) => [v.hash, v]),
  );
  const raw = [],
    parsed = [];
  for (const tx of s.transactions) {
    const local = tx.source.startsWith('User-imported');
    const original = local ? imported.get(tx.evidenceId ?? tx.hash) : undefined;
    const value = local ? original?.payload : rawBySig.get(tx.signature);
    if (!value || evidenceHash(value.result ?? value) !== tx.hash)
      throw fail('Original response unavailable for this revision: ' + tx.signature, 409);
    raw.push(value);
    const supplement = local ? original?.parsed : parserBySig.get(tx.signature);
    if (supplement) parsed.push(supplement);
  }
  return {
    format: 'stria-evidence',
    version: 1,
    snapshot: { ...s, calculationVersion: s.calculationVersion ?? 'legacy-unversioned' },
    transactions: raw,
    parsed,
  };
});
async function newTrace(
  req: FastifyRequest,
  transactions: Snapshot['transactions'],
  title: string,
  coverage: Snapshot['coverage'] = [],
  walletAddress?: string,
  imported?: Partial<Snapshot>,
) {
  const provider = new Provider(walletAddress ? 25 : 10);
  const cutoffSlot = transactions.reduce((n, t) => Math.max(n, t.slot), 0);
  const s: Snapshot = {
    schemaVersion: 1,
    id: uid(),
    revision: 0,
    title,
    createdAt: new Date().toISOString(),
    network: 'mainnet-beta',
    rootEventId: null,
    rootAmount: '0',
    model: 'LIFO',
    transactions,
    coverage,
    labels: registry.programs.map((p) => ({
      address: p.address,
      label: p.name,
      category: p.category === 'bridge' ? 'bridge' : 'program',
      source: p.source,
      updatedAt: new Date().toISOString(),
    })),
    prices: [],
    groups: [],
    comments: [],
    view: walletAddress
      ? { ...defaults, walletAddress, minimumUsd: 1, collapseSwaps: false, hideTips: true }
      : defaults,
    cutoffSlot,
    days: 7,
  };
  s.labels.push(
    ...knownAccounts,
    ...registry.tips.map((address) => ({
      address,
      label: 'Jito tip account',
      category: 'tip' as const,
      source: 'https://docs.jito.wtf/lowlatencytxnsend/#gettipaccounts',
      updatedAt: new Date().toISOString(),
    })),
  );
  Object.assign(s, imported);
  if (!imported && !walletAddress && transactions.length === 1) {
    const focus = marketFocus(transactions[0]);
    if (focus?.multiple || focus?.settlement)
      s.view = { ...s.view, groupOwners: false, focusEvents: focus.ids };
  }
  if (s.rootEventId && !transactions.some((t) => t.events.some((e) => e.id === s.rootEventId)))
    throw fail('Imported origin does not match the normalized evidence');
  s.calculationVersion = calculationVersion;
  s.prices = imported?.prices ?? (await provider.priceEvidence(transactions));
  if (imported) {
    alignNativeOrigin(s, transactions);
    alignWithheldOrigin(s, transactions);
    calculate(s);
  }
  s.groups = coordination(s);
  return saveTrace(s, s.revision, workspace(req));
}
app.post(
  '/api/traces',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  async (req) => {
    const input = z
      .object({
        query: z.string().trim(),
        period: z
          .object({ start: z.iso.date(), end: z.iso.date() })
          .refine((v) => v.start <= v.end, 'End date precedes start date')
          .optional(),
      })
      .parse(req.body);
    let query: string;
    try {
      query = parseSearch(input.query).value;
    } catch (e) {
      throw fail((e as Error).message);
    }
    const p = new Provider(35);
    if (signature.safeParse(query).success) {
      const tx = await p.transaction(query);
      return newTrace(req, [tx], `Trace ${query.slice(0, 8)}`);
    }
    pubkey.parse(query);
    const slot = await p.rpc('getSlot', [{ commitment: 'finalized' }]);
    const period = input.period;
    const history = await p.history(
      query,
      0,
      slot,
      undefined,
      period ? Date.parse(period.end) / 1000 + 86399 : undefined,
      20,
      'desc',
      period ? Date.parse(period.start) / 1000 : undefined,
    );
    if (period && !history.transactions.length)
      throw fail('No transactions returned for this UTC period.', 404);
    if (!history.transactions.length)
      throw fail(
        'Address is valid, but the provider returned no transactions on Solana Mainnet.',
        404,
      );
    return newTrace(
      req,
      history.transactions,
      `Wallet ${query.slice(0, 8)}`,
      [history.coverage],
      query,
    );
  },
);
app.post(
  '/api/traces/:id/older-wallet-activity',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  async (req) => {
    const { revision, limit } = z
      .object({
        revision: z.number().int().positive(),
        limit: z.union([z.literal(20), z.literal(100)]).default(20),
      })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision)
      throw fail('Wallet activity changed. Reopen the investigation.', 409);
    const window = s.coverage[0];
    if (!window || window.address !== s.view.walletAddress || !window.cursor)
      throw fail('No earlier page is available.', 409);
    const p = new Provider(limit + 30);
    const page = await p.history(
      window.address,
      window.fromSlot,
      window.toSlot,
      window.cursor,
      window.toTime,
      limit,
      'desc',
      window.fromTime,
    );
    const existing = new Set(s.transactions.map((t) => t.signature));
    const added = page.transactions.filter((t) => !existing.has(t.signature));
    s.transactions.push(...added);
    s.coverage[0] = {
      ...page.coverage,
      transactions: window.transactions + page.transactions.length,
    };
    s.prices.push(...(await p.priceEvidence(added)));
    s.groups = coordination(s);
    return saveTrace(s);
  },
);
app.post(
  '/api/traces/:id/comparison-input',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  async (req) => {
    const { query, revision } = z
      .object({ query: z.string().trim().min(1).max(6000), revision: z.number().int() })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision) throw fail('Revision changed. Reopen flow analysis.', 409);
    const inputs = s.view.comparisonInputs ?? [];
    let values: string[];
    try {
      values = [
        ...new Set(
          query
            .split(/[\s,]+/)
            .filter(Boolean)
            .map((q) => parseSearch(q).value),
        ),
      ].filter((v) => !inputs.includes(v));
    } catch (e) {
      throw fail((e as Error).message);
    }
    if (!values.length) return s;
    if (inputs.length + values.length > 12) throw fail('Compare up to 12 sources at once.');
    const p = new Provider(35 * values.length);
    const transactions = new Map(s.transactions.map((t) => [t.signature, t]));
    for (const value of values) {
      let added: Snapshot['transactions'];
      if (signature.safeParse(value).success) {
        added = [transactions.get(value) ?? (await p.transaction(value))];
      } else {
        pubkey.parse(value);
        const page = await p.history(value, 0, s.cutoffSlot, undefined, undefined, 20, 'desc');
        added = page.transactions;
        s.coverage.push(page.coverage);
      }
      if (!added.length)
        throw fail('No transactions found for ' + value + ' up to the investigation cutoff.', 404);
      if (added.some((t) => t.slot > s.cutoffSlot))
        throw fail('Input ' + value + ' is later than the investigation cutoff.');
      for (const tx of added)
        if (!transactions.has(tx.signature)) transactions.set(tx.signature, tx);
    }
    s.transactions = [...transactions.values()];
    s.groups = coordination(s);
    s.view = { ...s.view, comparisonInputs: [...inputs, ...values] };
    return saveTrace(s);
  },
);
app.post(
  '/api/traces/:id/sale-evidence',
  { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
  async (req) => {
    const { actionId } = z.object({ actionId: z.string().max(160) }).parse(req.body);
    const original = await getTrace((req.params as { id: string }).id);
    const sale = decodedSales(original.transactions).find((row) => row.action.id === actionId);
    if (!sale) throw fail('Select a decoded sale with a SOL or USDC receipt.');
    const p = new Provider(160),
      mint = sale.sold.asset.mint,
      slot = sale.tx.slot;
    const end = Math.min(slot + 216000, await p.rpc('getSlot', [{ commitment: 'finalized' }]));
    const pages = [
      await p.history(mint, 0, slot, undefined, undefined, 3, 'asc'),
      await p.history(
        sale.owner,
        Math.max(0, slot - 216000),
        slot,
        undefined,
        undefined,
        24,
        'desc',
      ),
      await p.history(sale.owner, slot, end, undefined, undefined, 64, 'asc'),
    ];
    // Walk exact token accounts backwards. A high-volume intermediary cannot exhaust RPC credits.
    const pending = [{ address: sale.sold.source, to: slot, depth: 0 }],
      visited = new Set<string>();
    let issue: Snapshot['transactions'][number] | undefined;
    while (pending.length && visited.size < 6) {
      const next = pending.shift()!;
      if (visited.has(next.address)) continue;
      visited.add(next.address);
      const loaded = await p.history(next.address, 0, next.to, undefined, undefined, 48, 'desc');
      pages.push(loaded);
      const found = loaded.transactions
        .filter(
          (t) =>
            !t.failed &&
            t.events.some(
              (e) => e.kind === 'mint' && e.asset.mint === mint && e.target === next.address,
            ),
        )
        .sort((a, b) => a.slot - b.slot)[0];
      if (found) {
        if (!issue || found.slot < issue.slot) issue = found;
      }
      if (next.depth >= 3) continue;
      const funding = new Map<string, { to: number; total: bigint }>();
      for (const t of loaded.transactions)
        for (const e of upstreamTransfers(t, sale.sold.asset.id)) {
          if (e.target !== next.address || visited.has(e.source)) continue;
          const f = funding.get(e.source) ?? { to: 0, total: 0n };
          f.to = Math.max(f.to, t.slot);
          f.total += BigInt(e.amount);
          funding.set(e.source, f);
        }
      for (const [address, f] of [...funding]
        .sort((a, b) => (a[1].total > b[1].total ? -1 : a[1].total < b[1].total ? 1 : 0))
        .slice(0, 3)) {
        const queued = pending.find((p) => p.address === address);
        if (queued) queued.to = Math.max(queued.to, f.to);
        else pending.push({ address, to: f.to, depth: next.depth + 1 });
      }
    }
    if (issue && issue.slot > 0)
      pages.push(await p.history(mint, 0, issue.slot - 1, undefined, undefined, 3, 'desc'));
    const rows = [
      ...new Map(
        [...pages.flatMap((page) => page.transactions), ...original.transactions].map((t) => [
          t.signature,
          t,
        ]),
      ).values(),
    ];
    return newTrace(req, rows, 'Token sale · ' + sale.sold.asset.symbol, [
      ...original.coverage,
      ...pages.map((p) => p.coverage),
    ]);
  },
);
app.post('/api/accounts/history', async (req) => {
  const { address, cursor, toSlot } = z
    .object({
      address: pubkey,
      cursor: z.string().max(2000).optional(),
      toSlot: z.number().int().nonnegative().optional(),
    })
    .parse(req.body);
  const p = new Provider(35);
  const slot = toSlot ?? (await p.rpc('getSlot', [{ commitment: 'finalized' }]));
  const history = await p.history(address, 0, slot, cursor, undefined, 20, 'desc');
  await resolveTokenSymbols(history.transactions);
  return walletHistoryRows(address, slot, history);
});
app.get('/api/traces/:id/wallet-history', async (req) => {
  const s = await getTrace((req.params as { id: string }).id);
  const window = walletWindowFor(s);
  if (!s.view.walletAddress || window?.address !== s.view.walletAddress)
    throw fail('No wallet history in this investigation.');
  return walletHistoryRows(window.address, window.toSlot, {
    coverage: window,
    transactions: [...s.transactions].sort(
      (a, b) => b.slot - a.slot || (b.index ?? 0) - (a.index ?? 0),
    ),
  });
});
function walletHistoryRows(
  address: string,
  slot: number,
  history: { coverage: Snapshot['coverage'][number]; transactions: Snapshot['transactions'] },
) {
  return {
    address,
    toSlot: slot,
    cursor: history.coverage.cursor,
    coverage: history.coverage.reason,
    addressWarnings: matchedWarnings([address, ...transactionAddresses(history.transactions)]),
    accountNames: Object.fromEntries(
      transactionLabels(history.transactions)
        .reverse()
        .map((l) => [l.address, l.label]),
    ),
    transactions: history.transactions.map((tx) => ({
      signature: tx.signature,
      slot: tx.slot,
      time: tx.time,
      failed: tx.failed,
      nonce: tx.nonce?.[0],
      movements: tx.events
        .filter((e) => e.kind === 'transfer')
        .map((e) => ({
          source: e.sourceOwner ?? e.source,
          target: e.targetOwner ?? e.target,
          amount: e.amount,
          fill: execution(tx, e),
          gecko: e.asset.gecko,
          symbol: e.asset.symbol,
          mint: e.asset.mint,
          decimals: e.asset.decimals,
        }))
        .sort(
          (a, b) =>
            Number(b.source === address || b.target === address) -
            Number(a.source === address || a.target === address),
        ),
      transfers: tx.events.filter((e) => e.kind === 'transfer').length,
      poolActivity: poolMovements([tx]).map((m, i, all) =>
        m.kind === 'migration'
          ? 'Verified pool migration'
          : withdrawalWindow(all, i).large
            ? 'Large liquidity withdrawal'
            : 'Liquidity withdrawal',
      ),
      protocols: [...new Set(tx.actions.map((a) => a.protocol))],
    })),
  };
}

const nonnegative = z.number().int().nonnegative();
const rawAmount = z.string().regex(/^\d+$/);
const modelAmounts = z.object({ LIFO: rawAmount, FIFO: rawAmount, HAIRCUT: rawAmount });
const receiptSchema = z
  .object({
    address: pubkey,
    fromSlot: nonnegative,
    toSlot: nonnegative,
    status: z.enum(['complete', 'partial']),
    scope: z.enum(['slot-interval', 'research-window']).optional(),
    reason: z.string().max(2000),
    provider: z.enum(['rpc', 'helius']).optional(),
    cursor: z.string().max(2000).optional(),
    checkedForEvent: z.string().max(256).optional(),
    afterOutput: z.string().max(256).optional(),
    fromTime: nonnegative.optional(),
    toTime: nonnegative.optional(),
    transactions: nonnegative,
    comparison: z
      .object({
        rootEventId: z.string().max(256),
        rootAmount: rawAmount,
        firstRevision: nonnegative,
        lastRevision: nonnegative,
        before: modelAmounts,
        after: modelAmounts,
        added: z.array(signature).max(5000),
      })
      .optional(),
  })
  .refine((c) => c.fromSlot <= c.toSlot);
const authorSchema = z.object({
  investigation: z.string().max(150),
  revision: nonnegative,
  calculation: z.string().max(100),
  coverage: z.array(receiptSchema).max(20000),
});
const historySchema = z
  .array(z.object({ eventId: z.string().max(256), amount: rawAmount, revision: nonnegative }))
  .max(20000);
const pricesSchema = z
  .array(
    z.object({
      mint: z.string().max(100),
      price: z.number().nonnegative().nullable(),
      observedAt: nonnegative.nullable(),
      requestedAt: nonnegative,
      source: z.string().max(500),
      status: z.enum(['available', 'stale', 'unavailable']),
    }),
  )
  .max(100000);
app.post('/api/import', async (req) => {
  const p = z
    .object({
      title: z.string().max(120).default('Imported evidence'),
      transactions: z.array(z.any()).min(1).max(5000),
      parsed: z.array(z.any()).max(5000).default([]),
      snapshot: z
        .object({
          transactions: z
            .array(
              z.object({
                signature,
                hash: z.string().regex(/^[a-f0-9]{64}$/),
                transferFeeSchedules: z
                  .record(
                    pubkey,
                    z.object({
                      slot: z.number().int().nonnegative(),
                      owner: pubkey,
                      older: feeRate,
                      newer: feeRate,
                    }),
                  )
                  .optional(),
              }),
            )
            .max(5000)
            .optional(),
          id: z.string().max(150).optional(),
          revision: nonnegative.optional(),
          calculationVersion: z.string().max(100).optional(),
          coverage: z.array(receiptSchema).max(20000).optional(),
          authorEvidence: z.array(authorSchema).max(100).optional(),
          originHistory: historySchema.optional(),
          prices: pricesSchema.optional(),
          rootEventId: z.string().nullable(),
          rootAmount: z.string().regex(/^\d+$/),
          model: z.enum(['LIFO', 'FIFO', 'HAIRCUT']),
          title: z.string().max(120),
          view: viewSchema.optional(),
          days: z.number().int().min(1).max(365).optional(),
          comments: z
            .array(
              z.object({
                id: z.string().max(100),
                kind: z.enum(['Observation', 'Model estimate', 'Hypothesis']).optional(),
                eventId: z.string().nullable(),
                text: z.string().max(4000),
                createdAt: z.string().max(50),
              }),
            )
            .max(2000)
            .optional(),
          labels: z
            .array(
              z.object({
                address: pubkey,
                catalogRole: z.string().max(80).optional(),
                references: z
                  .array(
                    z.object({
                      label: z.string().max(80),
                      role: z.string().max(80),
                      source: httpUrl,
                    }),
                  )
                  .max(100)
                  .optional(),
                label: z.string().max(80),
                category: z.enum(['wallet', 'cex', 'program', 'bridge', 'tip']),
                source: httpUrl,
                updatedAt: z.string().max(50),
              }),
            )
            .max(50000)
            .optional(),
        })
        .optional(),
    })
    .parse(req.body);
  const normalized = [];
  const schedules = new Map(
    p.snapshot?.transactions?.map((t) => [t.signature, t.transferFeeSchedules]),
  );
  for (const raw of p.transactions) {
    const sig = (raw.result ?? raw).transaction?.signatures?.[0],
      n = normalize(
        raw,
        registry.programs,
        registry.tips,
        'User-imported RPC response',
        p.parsed.find((r) => r.signature === sig),
      );
    n.warnings.push('Imported response: finalized commitment has not been independently verified');
    const rates = schedules.get(n.signature);
    if (rates) applyTransferFees(n, rates);
    normalized.push(n);
    await db.query(
      'INSERT INTO imported_evidence(hash,signature,payload,parsed) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [
        (n.evidenceId = evidenceHash({
          raw,
          parsed: p.parsed.find((r) => r.signature === sig) ?? null,
        })),
        n.signature,
        JSON.stringify(raw),
        JSON.stringify(p.parsed.find((r) => r.signature === sig) ?? null),
      ],
    );
  }
  if (new Set(normalized.map((t) => t.signature)).size !== normalized.length)
    throw fail('Duplicate transaction in import');
  await new Provider(12).transferFees(normalized);
  const original = p.snapshot;
  if (!original) return newTrace(req, normalized, p.title);
  const {
    id,
    revision,
    calculationVersion: engine,
    coverage,
    authorEvidence,
    transactions: manifest,
    ...settings
  } = original;
  if (manifest) {
    const hashes = new Map(manifest.map((t) => [t.signature, t.hash]));
    if (
      hashes.size !== manifest.length ||
      hashes.size !== normalized.length ||
      normalized.some((t) => hashes.get(t.signature) !== t.hash)
    )
      throw fail('Transaction hashes differ from the exported manifest.');
  }
  const receipts = [...(authorEvidence ?? [])];
  if (coverage?.length || !receipts.length)
    receipts.push({
      investigation: id ?? 'Imported investigation',
      revision: revision ?? 0,
      calculation: engine ?? 'legacy-unversioned',
      coverage: coverage ?? [],
    });
  return newTrace(req, normalized, original.title, [], undefined, {
    ...settings,
    authorEvidence: receipts,
  });
});
const connectionHistoryInput = z
  .object({
    addresses: z.array(pubkey).min(2).max(6),
    expand: z.boolean().default(false),
    maxIntermediaries: z
      .number()
      .int()
      .min(0)
      .max(maxConnectionIntermediaries)
      .default(defaultConnectionIntermediaries),
    start: z.iso.date(),
    end: z.iso.date(),
    revision: z.number().int().optional(),
  })
  .refine((x) => x.start <= x.end, 'Invalid date range');
async function connectionHistory(req: FastifyRequest) {
  const input = connectionHistoryInput.parse(req.body);
  const id = (req.params as { id?: string }).id,
    s = id ? await getTrace(id) : undefined;
  if (s && input.revision !== s.revision)
    throw fail('Investigation changed. Reopen before adding history.', 409);
  const provider = new Provider(100),
    from = Date.parse(input.start) / 1000,
    through = Date.parse(input.end) / 1000 + 86399;
  const matches = (c: Snapshot['coverage'][number], address: string) =>
    c.address === address &&
    c.fromTime === from &&
    c.toTime === through &&
    c.provider === 'helius' &&
    c.fromSlot === 0;
  const coverage = [...(s?.coverage ?? [])],
    txs = new Map((s?.transactions ?? []).map((t) => [t.signature, t]));
  const candidates =
    input.expand && s
      ? historyCandidates(s, input.addresses, input.maxIntermediaries, from, through)
      : [...new Set(input.addresses)];
  const prior = new Map(coverage.filter((c) => matches(c, c.address)).map((c) => [c.address, c]));
  const pending = candidates.filter((address) => {
    const previous = prior.get(address);
    return !previous || (previous.status !== 'complete' && !!previous.cursor);
  });
  // Give newly discovered accounts a first page before paging prolific accounts again.
  pending.sort((a, b) => (prior.get(a)?.transactions ?? 0) - (prior.get(b)?.transactions ?? 0));
  if (!pending.length && s) return s;
  const cutoff = await provider.rpc('getSlot', [{ commitment: 'finalized' }]);
  for (const address of pending.slice(0, input.expand ? 4 : 6)) {
    const i = coverage.findIndex((c) => matches(c, address)),
      prev = prior.get(address);
    const h = await provider.history(
      address,
      0,
      prev?.toSlot ?? cutoff,
      prev?.cursor,
      through,
      input.expand ? 25 : 50,
      'desc',
      from,
    );
    for (const t of h.transactions) if (!txs.has(t.signature)) txs.set(t.signature, t);
    const c = { ...h.coverage, transactions: (prev?.transactions ?? 0) + h.transactions.length };
    if (i < 0) coverage.push(c);
    else coverage[i] = c;
  }
  if (!s)
    return newTrace(
      req,
      [...txs.values()],
      'Connections ' + input.addresses[0].slice(0, 8),
      coverage,
    );
  const next = {
    ...s,
    coverage,
    transactions: [...txs.values()],
    cutoffSlot: Math.max(s.cutoffSlot, cutoff),
  };
  next.groups = coordination(next);
  return saveTrace(next);
}
app.post(
  '/api/connections/history',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  connectionHistory,
);
app.post(
  '/api/traces/:id/connections/history',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  connectionHistory,
);
app.patch('/api/traces/:id', async (req) => {
  const p = z
    .object({
      revision: z.number().int().positive(),
      title: z.string().trim().min(1).max(120).optional(),
      model: z.enum(['LIFO', 'FIFO', 'HAIRCUT']).optional(),
      rootEventId: z.string().optional(),
      rootAmount: z.string().regex(/^\d+$/).optional(),
      days: z.number().int().min(1).max(365).optional(),
      view: viewSchema.optional(),
    })
    .parse(req.body);
  const s = await getTrace((req.params as any).id);
  if (p.revision !== s.revision) throw fail('Revision conflict. Reload investigation.', 409);
  const next = { ...s, ...p };
  const placed = new Map(
    p.view?.canvasNotes?.filter((n) => n.commentId).map((n) => [n.commentId, n]),
  );
  if (placed.size)
    next.comments = s.comments.map((c) => {
      const n = placed.get(c.id);
      return n ? { ...c, text: n.text, kind: n.kind } : c;
    });
  if (
    next.rootEventId &&
    !next.transactions.some((t) => t.events.some((e) => e.id === next.rootEventId))
  )
    throw fail('Origin event not found');
  if (
    next.rootEventId &&
    (next.rootEventId !== s.rootEventId || next.rootAmount !== s.rootAmount)
  ) {
    const history = [...(s.originHistory ?? [])];
    if (!history.length && s.rootEventId)
      history.push({ eventId: s.rootEventId, amount: s.rootAmount, revision: s.revision });
    next.originHistory = [
      ...history,
      { eventId: next.rootEventId, amount: next.rootAmount, revision: s.revision + 1 },
    ];
  }
  calculate(next);
  const saved = await saveTrace(next);
  return (req.query as { receipt?: string }).receipt === '1'
    ? { revision: saved.revision, savedAt: saved.savedAt, comments: saved.comments }
    : saved;
});
app.post('/api/traces/:id/comments', async (req) => {
  const p = z
    .object({
      text: z.string().trim().min(1).max(4000),
      kind: z.enum(['Observation', 'Model estimate', 'Hypothesis']).optional(),
      eventId: z.string().nullable().default(null),
    })
    .parse(req.body);
  const s = await getTrace((req.params as any).id);
  s.comments.push({ ...p, id: uid(), createdAt: new Date().toISOString() });
  return saveTrace(s);
});
app.post('/api/traces/:id/labels', async (req) => {
  const p = z
    .object({
      address: pubkey,
      label: z.string().trim().min(1).max(80),
      category: z.enum(['wallet', 'cex', 'program', 'bridge', 'tip']),
      source: httpUrl,
    })
    .parse(req.body);
  const s = await getTrace((req.params as any).id);
  s.labels = s.labels.filter((l) => l.address !== p.address);
  s.labels.push({ ...p, updatedAt: new Date().toISOString() });
  return saveTrace(s);
});
app.post(
  '/api/traces/:id/reverse-amounts',
  { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
  async (req) => {
    const { revision, includeReceipts } = z
      .object({ includeReceipts: z.boolean().optional(), revision: z.number().int().positive() })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision) throw fail('Map changed. Reload before continuing.', 409);
    if (!s.view.reverseTrace) throw fail('Requires a reverse trace.', 422);

    let added: Snapshot['transactions'] = [];
    if (includeReceipts) {
      const run = s.view.reverseTrace;
      const tx = s.transactions.find((t) => !t.failed && t.events.some((e) => e.id === run.start));
      const anchor = tx?.events.find((e) => e.id === run.start);
      if (!tx || !anchor || boundary(s, tx, anchor) || !pubkey.safeParse(anchor.source).success)
        throw fail('Choose a direct payment to check earlier receipts.', 422);
      if (run.receiptScan?.finished) throw fail('No more receipt pages for this payment.', 422);
      const provider = new Provider(64);
      const page = await provider.history(
        anchor.source,
        0,
        anchor.slot,
        run.receiptScan?.cursor,
        undefined,
        config.helius ? 50 : 8,
        'desc',
        undefined,
        new Map(s.transactions.map((t) => [t.signature, t])),
        true,
      );
      added = supplement(s, anchor, page.transactions, page.coverage.cursor);
      if ((s.view.pinnedEvents?.length ?? 0) > 20000)
        throw fail('Unpin some movements before continuing.', 422);
      if (added.length) {
        await ensurePoolSwaps(added);
        s.prices.push(...(await provider.priceEvidence(added)));
      }
    }
    s.view.reverseLedgers = ledgersSchema.parse(
      await extendLedgers(s, new Provider(64), config.helius ? 8 : 1, !!config.helius),
    );
    const next = await saveTrace(s);
    return {
      revision: next.revision,
      savedAt: next.savedAt,
      ledgers: next.view.reverseLedgers,
      extra: includeReceipts
        ? {
            transactions: added,
            labels: next.labels,
            prices: next.prices,
            trace: next.view.reverseTrace,
            pins: next.view.pinnedEvents,
          }
        : undefined,
    };
  },
);
app.post(
  '/api/traces/:id/reverse-step',
  { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
  async (req) => {
    const { revision, start, older } = z
      .object({
        older: z.number().int().nonnegative().optional(),
        revision: z.number().int().positive(),
        start: reverseOptions.optional(),
      })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision) throw fail('Map changed. Reload before continuing.', 409);
    let run = start ? beginReverse(start) : s.view.reverseTrace;
    if (older !== undefined) {
      if (!run?.steps[older]?.cursor) throw fail('No earlier page for this branch', 422);
      run = resumeOlder(run, older);
    }
    if (!run?.pending.length) throw fail('No pending reverse trace.', 422);
    if (run.pending.length + run.steps.length > 395)
      throw fail('Branch limit reached. Start from a specific earlier transfer.', 422);
    const task = run.pending[0];
    const tx = s.transactions.find((t) => !t.failed && t.events.some((e) => e.id === task.id));
    const anchor = tx?.events.find((e) => e.id === task.id);
    if (!tx || !anchor) throw fail('Source movement missing from this map.', 422);
    const stop =
      boundary(s, tx, anchor) ??
      (!pubkey.safeParse(anchor.source).success ? 'No on-chain debit account' : undefined);
    const provider = new Provider(64);
    const page =
      stop || openingBalance(tx, anchor) === '0'
        ? undefined
        : await reversePage(provider, !!config.helius, s, run, anchor);
    const result = advanceReverse(
      s,
      run,
      anchor,
      page?.transactions ?? [],
      page?.cursor,
      stop,
      page?.scanned,
      page?.indexed,
    );
    if (result.added.length) {
      await ensurePoolSwaps(result.added);
      s.transactions.push(...result.added);
      s.prices.push(...(await provider.priceEvidence(result.added)));
    }
    const pins = new Set([
      ...(s.view.pinnedEvents ?? []),
      anchor.id,
      ...result.chosen.map((e) => e.id),
    ]);
    if (pins.size > 20000) throw fail('Unpin some movements before continuing.', 422);
    s.view.pinnedEvents = [...pins];
    delete s.view.reverseLedgers;
    s.view.reverseTrace = reverseSchema.parse(result.run);
    const next = await saveTrace(s);
    // Return only the appended evidence, avoiding a full journal download per hop.
    const added = new Set(result.added.map((t) => t.signature));
    return {
      revision: next.revision,
      savedAt: next.savedAt,
      view: next.view,
      labels: next.labels,
      prices: next.prices,
      transactions: next.transactions.filter((t) => added.has(t.signature)),
    };
  },
);
app.post(
  '/api/traces/:id/asset-sources',
  { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
  async (req) => {
    const { eventId, revision, cursor, add } = z
      .object({
        eventId: z.string().min(1).max(256),
        revision: z.number().int().positive(),
        cursor: z.string().min(1).max(1024).optional(),
        add: z
          .object({
            signature,
            id: z.string().min(1).max(256),
            amount: z.string().regex(/^\d+$/),
            source: z.string().max(128),
          })
          .optional(),
      })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision)
      throw fail('Investigation changed. Reopen before tracing sources.', 409);
    const tx = s.transactions.find((t) => !t.failed && t.events.some((e) => e.id === eventId));
    const anchor = tx?.events.find((e) => e.id === eventId);
    if (!anchor || !pubkey.safeParse(anchor.source).success)
      throw fail('Select a movement with an on-chain source account.', 422);
    const known = new Map(s.transactions.map((t) => [t.signature, t]));
    const p = new Provider(64);
    if (add) {
      const candidate = known.get(add.signature) ?? (await p.transaction(add.signature, true));
      if (!known.has(add.signature)) await ensurePoolSwaps([candidate]);
      const credit = priorCredits(anchor, [candidate]).credits.find((e) => e.id === add.id);
      if (
        !credit ||
        credit.signature !== add.signature ||
        credit.amount !== add.amount ||
        credit.source !== add.source
      )
        throw fail('This receipt could not be verified. Refresh the search before adding it.', 409);
      if (known.has(add.signature)) return s;
      s.transactions.push(candidate);
      // Keep the chosen credit visible on a filtered map after reopening it.
      const pins = new Set(s.view.pinnedEvents);
      pins.add(credit.id);
      if (pins.size > 20000) throw fail('Unpin some transfers before adding more.', 422);
      s.view.pinnedEvents = [...pins];
      s.prices.push(...(await p.priceEvidence([candidate])));
      return saveTrace(s);
    }
    // Preview one page on the exact debited account. Only explicitly added transactions
    // enter the journal. A sparse selection can never satisfy an attribution coverage gap.
    const page = await p.history(
      anchor.source,
      0,
      anchor.slot,
      cursor ?? (config.helius ? undefined : anchor.signature),
      undefined,
      config.helius ? 100 : 15,
      'desc',
      undefined,
      known,
      true,
    );
    if (page.coverage.cursor && page.coverage.cursor === cursor)
      throw fail('The history provider repeated a page. Retry the search.', 502);
    return {
      ...priorCredits(
        anchor,
        page.transactions.filter((t) => !known.has(t.signature)),
      ),
      scanned: page.transactions.length,
      cursor: page.coverage.cursor,
      provider: config.helius ? 'helius' : 'rpc',
    } satisfies SourcePage;
  },
);
app.post(
  '/api/traces/:id/funding',
  { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
  async (req) => {
    const { address, revision } = z
      .object({
        address: pubkey,
        revision: z.number().int().positive().optional(),
      })
      .parse(req.body);
    if (!config.helius)
      throw fail(
        'Oldest-first funding lookup requires Helius; loaded funding remains available',
        422,
      );
    const p = new Provider(8);
    const s = await getTrace((req.params as any).id);
    if (revision != null && s.revision !== revision)
      throw fail('Investigation changed. Reopen before checking SOL funding.', 409);
    const previous = s.funding?.find((f) => f.address === address);
    if (previous?.complete && previous.event) return s;
    const result = await earliestFunding(
      address,
      previous,
      (cursor) =>
        p.rpc('getTransactionsForAddress', [
          address,
          {
            transactionDetails: 'full',
            encoding: 'jsonParsed',
            sortOrder: 'asc',
            limit: 100,
            commitment: 'finalized',
            maxSupportedTransactionVersion: 1,
            filters: { tokenAccounts: 'none' },
            ...(cursor ? { paginationToken: cursor } : {}),
          },
        ]),
      (raw) =>
        normalize(raw, registry.programs, registry.tips, 'Helius oldest-first account history'),
    );
    s.funding = [...(s.funding ?? []).filter((f) => f.address !== address), result];
    return saveTrace(s);
  },
);
app.get(
  '/api/nonce/:signature',
  {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  },
  async (req, reply) => {
    const sig = signature.parse((req.params as any).signature);
    const provider = new Provider(9);
    const check = await checkNonce(sig, provider.rpc.bind(provider));
    if (!check) throw fail('No first-instruction nonce candidate in finalized evidence.', 404);
    if (check.result !== 'unknown') reply.header('Cache-Control', 'private, max-age=3600');
    return check;
  },
);
app.get('/api/raw/:signature', async (req) => {
  const sig = signature.parse((req.params as any).signature),
    hash = (req.query as any).hash;
  if (hash) {
    const r = await db.query(
      `SELECT payload,parsed AS "parsedEvidence",fetched_at FROM imported_evidence WHERE hash=$1 AND signature=$2 AND EXISTS (SELECT 1 FROM revisions r JOIN traces t ON t.id=r.trace_id WHERE t.workspace IS NOT DISTINCT FROM $3 AND r.snapshot->'transactions' @> jsonb_build_array(jsonb_build_object('evidenceId',$1::text)))`,
      [hash, sig, workspace(req)],
    );
    if (r.rowCount) return { ...r.rows[0], source: 'User-imported RPC response' };
  }
  const r = await db.query(
    'SELECT payload,source,fetched_at FROM raw_transactions WHERE signature=$1',
    [sig],
  );
  if (!r.rowCount) throw fail('Raw response unavailable', 404);
  const parsed = (await db.query('SELECT payload FROM parsed_evidence WHERE signature=$1', [sig]))
    .rows[0]?.payload;
  return { ...r.rows[0], parsedEvidence: parsed };
});
async function enqueue(traceId: string, kind: 'trace' | 'export', params: unknown) {
  await getTrace(traceId);
  const client = await db.connect(),
    id = uid();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO jobs(id,trace_id,kind,params) VALUES($1,$2,$3,$4)', [
      id,
      traceId,
      kind,
      JSON.stringify(params),
    ]);
    await boss.send(
      kind,
      { id },
      {
        retryLimit: 2,
        retryDelay: 5,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    );
    await client.query('COMMIT');
    return { id };
  } catch (e) {
    await client.query('ROLLBACK');
    if ((e as any).code === '23505') throw fail('A task of this kind is already running', 409);
    throw e;
  } finally {
    client.release();
  }
}
// Page forward from the actual credit. This lookup adds evidence to the same case
// without changing the investigator's attribution origin or following a shared pool.
app.post(
  '/api/traces/:id/market-outflows',
  { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  async (req) => {
    const { revision, outputId } = z
      .object({ revision: z.number().int().positive(), outputId: z.string().max(256) })
      .parse(req.body);
    const s = await getTrace((req.params as { id: string }).id);
    if (s.revision !== revision)
      throw fail('Investigation changed. Reopen before loading payments.', 409);
    const tx = s.transactions.find((t) => t.events.some((e) => e.id === outputId));
    if (!tx || tx.failed) throw fail('Swap transaction missing.', 404);
    await ensurePoolSwaps([tx]);
    const receipts = marketRoutes(tx).flatMap(linkedReceipts);
    const output = receipts.find((e) => e.id === outputId);
    if (!output)
      throw fail(
        'Select a verified receipt. Intermediate pool transfers stay inside the route.',
        422,
      );
    // Query the credited token account so unrelated activity at a busy owner cannot
    // crowd out its payments. WSOL can be unwrapped into the owner's native balance.
    const address = historyAddress(output);
    const related = receipts.filter((e) => historyAddress(e) === address);
    const ids = new Set(related.map((e) => e.id));
    const provider = config.helius ? 'helius' : 'rpc';
    const previous = s.coverage.find(
      (c) =>
        c.afterOutput && ids.has(c.afterOutput) && c.provider === provider && c.address === address,
    );
    const firstLookup =
      s.transactions.length === 1 &&
      !s.rootEventId &&
      !s.view.walletAddress &&
      !s.view.connectionPath?.length &&
      !s.view.focusEvents?.length;
    const p = new Provider(36);
    const cutoff = previous?.cursor
      ? previous.toSlot
      : await p.rpc('getSlot', [{ commitment: 'finalized' }]);
    if (!Number.isSafeInteger(cutoff) || cutoff < tx.slot)
      throw fail('Invalid finalized slot.', 502);
    const known = new Map(s.transactions.map((t) => [t.signature, t]));
    const page = await p.history(
      address,
      tx.slot,
      cutoff,
      previous?.cursor,
      undefined,
      25,
      'asc',
      undefined,
      known,
    );
    for (const item of page.transactions) {
      if (item.slot < tx.slot || item.slot > cutoff)
        throw fail('Payment history outside requested slots.', 502);
      if (!known.has(item.signature)) known.set(item.signature, item);
    }
    s.transactions = [...known.values()];
    s.cutoffSlot = Math.max(s.cutoffSlot, cutoff);
    s.coverage = s.coverage.filter((c) => !c.afterOutput || !ids.has(c.afterOutput));
    s.coverage.push({
      ...page.coverage,
      afterOutput: outputId,
      transactions: (previous?.cursor ? previous.transactions : 0) + page.transactions.length,
    });
    // An ascending indexed page can stop midway through its last slot. Only the
    // earlier slots are fully covered and may support a complete attribution.
    const last = page.transactions.at(-1);
    if (
      provider === 'helius' &&
      tx.slot >= firstOwnerHistorySlot &&
      page.coverage.cursor &&
      last &&
      last.slot > tx.slot
    ) {
      if (page.transactions.some((t, i) => i > 0 && t.slot < page.transactions[i - 1].slot))
        throw fail('Unexpected payment history order.', 502);
      s.coverage.push({
        address,
        provider,
        afterOutput: outputId,
        scope: 'slot-interval',
        fromSlot: tx.slot,
        toSlot: last.slot - 1,
        status: 'complete',
        reason: 'Indexed recipient history through the last fully read slot.',
        transactions: s.transactions.filter(
          (t) =>
            t.slot >= tx.slot &&
            t.slot < last.slot &&
            t.balances.some((b) => b.account === address || b.owner === address),
        ).length,
      });
    }
    {
      const field =
        firstLookup || s.view.focusEvents?.includes(output.id) ? 'focusEvents' : 'marketEvents';
      const payments = related
        .flatMap((receipt) => receiptOutflows(s, receipt))
        .filter((p) => p.amounts.some((a) => BigInt(a) > 0n));
      const keep = new Set(s.view[field]);
      const spent = new Set(payments.map((p) => p.event.signature));
      for (const { event } of payments) keep.add(event.id);
      const next = s.transactions.filter((t) => spent.has(t.signature));
      await ensurePoolSwaps(next);
      // A payment can itself buy another asset. Keep that swap and its settlement
      // on this map so the next history request can extend the same investigation.
      for (const t of [tx, ...next]) {
        if (t !== tx && !t.actions.some((a) => a.poolSwap || a.swap)) continue;
        const focus = marketFocus(t);
        if (focus?.multiple || focus?.settlement) {
          for (const id of focus.ids) keep.add(id);
          continue;
        }
        for (const e of t.events)
          if (['transfer', 'wrap', 'unwrap', 'tip'].includes(e.kind)) keep.add(e.id);
      }
      s.view = { ...s.view, [field]: [...keep] };
    }
    alignNativeOrigin(s, s.transactions);
    alignWithheldOrigin(s, s.transactions);
    s.groups = coordination(s);
    return saveTrace(s);
  },
);
app.post('/api/traces/:id/verify-history', async (req) => {
  const p = z
    .object({
      revision: z.number().int().positive(),
      eventId: z.string(),
      model: z.enum(['FIFO', 'LIFO', 'HAIRCUT']),
    })
    .parse(req.body);
  const s = await getTrace((req.params as { id: string }).id);
  if (s.revision !== p.revision)
    throw fail('Investigation changed. Reopen the transfer and retry.', 409);
  const pending = s.coverage.find(
    (c) =>
      c.checkedForEvent === p.eventId &&
      c.status === 'partial' &&
      c.cursor &&
      c.comparison?.rootEventId === s.rootEventId &&
      c.comparison?.rootAmount === s.rootAmount,
  );
  const gap = pending ?? calculate({ ...s, model: p.model }).allocations[p.eventId]?.historyGap;
  if (!gap) throw fail('This allocation has no missing history interval.', 409);
  const selected = s.transactions.flatMap((tx) => tx.events).find((e) => e.id === p.eventId)!;
  const throughSlot = selected.slot;
  const same = (c: Snapshot['coverage'][number]) =>
    !c.afterOutput &&
    c.scope === 'slot-interval' &&
    c.address === gap.address &&
    c.fromSlot === gap.fromSlot &&
    c.toSlot === throughSlot;
  const prior = s.coverage.find(
    (c) => same(c) && c.provider === (config.helius ? 'helius' : 'rpc'),
  );
  const page = await new Provider(35).history(
    gap.address,
    gap.fromSlot,
    throughSlot,
    prior?.cursor,
    undefined,
    25,
  );
  const bySignature = new Map(s.transactions.map((tx) => [tx.signature, tx]));
  for (const tx of page.transactions) {
    if (tx.slot < gap.fromSlot || tx.slot > throughSlot)
      throw fail('Provider returned a transaction outside the requested interval.', 502);
    bySignature.set(tx.signature, tx);
  }
  const added = page.transactions
    .filter((tx) => !s.transactions.some((t) => t.signature === tx.signature))
    .map((tx) => tx.signature);
  const amounts = (snapshot: Snapshot) => {
    const values = modelAllocations(snapshot, selected);
    if (!values) throw fail('Transfer has no attribution in this revision.', 409);
    return Object.fromEntries(values.map((v) => [v.model, v.allocation!.amount])) as Record<
      Model,
      string
    >;
  };
  const earlier =
    prior?.checkedForEvent === p.eventId &&
    prior.comparison?.rootEventId === s.rootEventId &&
    prior.comparison?.rootAmount === s.rootAmount &&
    prior.status === 'partial'
      ? prior.comparison
      : undefined;
  const coverage: Snapshot['coverage'][number] = {
    ...page.coverage,
    checkedForEvent: p.eventId,
    transactions: (prior?.cursor ? prior.transactions : 0) + page.transactions.length,
  };
  const next = {
    ...s,
    transactions: [...bySignature.values()],
    coverage: [...s.coverage.filter((c) => !same(c)), coverage],
  };
  if (
    !next.transactions.some((t) => t.events.some((e) => e.id === next.rootEventId)) ||
    !next.transactions.some((t) => t.events.some((e) => e.id === p.eventId))
  )
    throw fail(
      'Provider evidence no longer matches the selected transfers. The revision was retained.',
      409,
    );
  coverage.comparison = {
    rootEventId: s.rootEventId!,
    rootAmount: s.rootAmount,
    firstRevision: earlier?.firstRevision ?? s.revision,
    lastRevision: s.revision + 1,
    before: earlier?.before ?? amounts(s),
    after: amounts(next),
    added: [...new Set([...(earlier?.added ?? []), ...added])],
  };
  next.groups = coordination(next);
  return { snapshot: await saveTrace(next), coverage };
});
app.post('/api/traces/:id/expand', async (req) => {
  const p = z
    .object({
      address: pubkey,
      depth: z.number().int().min(1).max(maxTraceDepth).default(defaultTraceDepth),
      maxCalls: z.number().int().min(10).max(500).default(100),
      maxTransactions: z.number().int().min(10).max(5000).default(1000),
      maxNodes: z.number().int().min(2).max(1500).default(200),
      maxSeconds: z.number().int().min(10).max(600).default(180),
    })
    .parse(req.body);
  const s = await getTrace((req.params as any).id);
  if (!s.rootEventId) throw fail('Choose an origin transfer first');
  return enqueue(s.id, 'trace', p);
});
app.get(
  '/api/traces/:id/jobs',
  readBudget,
  async (req) =>
    (
      await db.query(
        "SELECT id,kind,state,progress,error,artifact,created_at,updated_at,params->>'format' AS format,params->>'revision' AS revision FROM jobs WHERE trace_id=$1 ORDER BY created_at DESC LIMIT 20",
        [(req.params as any).id],
      )
    ).rows,
);
app.get('/api/jobs/:id/events', async (req, reply) => {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  let closed = false;
  reply.raw.on('close', () => {
    closed = true;
  });
  while (!closed) {
    const r = await db.query('SELECT id,state,progress,error,artifact FROM jobs WHERE id=$1', [
      (req.params as any).id,
    ]);
    reply.raw.write(`data: ${JSON.stringify(r.rows[0] ?? { state: 'missing' })}\n\n`);
    if (!r.rowCount || ['completed', 'failed', 'cancelled', 'partial'].includes(r.rows[0].state))
      break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  reply.raw.end();
});
app.post('/api/jobs/:id/cancel', async (req) => {
  await db.query('UPDATE jobs SET cancel=true WHERE id=$1', [(req.params as any).id]);
  return { ok: true };
});
app.post('/api/jobs/:id/resume', async (req) => {
  const row = (await db.query('SELECT * FROM jobs WHERE id=$1', [(req.params as any).id])).rows[0];
  if (
    !row ||
    !['trace', 'export'].includes(row.kind) ||
    !['partial', 'cancelled', 'failed'].includes(row.state)
  )
    throw fail('Task cannot be resumed');
  return enqueue(row.trace_id, row.kind, {
    ...row.params,
    ...(row.kind === 'export' ? { renderToken: token() } : {}),
  });
});
app.post('/api/traces/:id/export', async (req) => {
  const p = z
    .object({
      format: z.enum(['mp4', 'webm', 'gif', 'png']),
      revision: z.number().int().positive().optional(),
      fps: z.number().int().min(5).max(30).default(15),
      duration: z.number().min(2).max(60).default(12),
      width: z.number().int().min(640).max(1920).default(1280),
      height: z.number().int().min(360).max(1080).default(720),
    })
    .parse(req.body);
  const s = await getTrace((req.params as any).id);
  if (p.revision !== undefined && p.revision !== s.revision)
    throw fail('Case changed before export. Retry with the current revision.', 409);
  return enqueue(s.id, 'export', { ...p, revision: s.revision, renderToken: token() });
});
app.get('/api/render/:token', async (req) => {
  const r = await db.query(
    "SELECT trace_id,params FROM jobs WHERE kind IN ('export','preview') AND state='running' AND params->>'renderToken'=$1",
    [(req.params as any).token],
  );
  if (!r.rowCount) throw fail('Render access expired', 404);
  return getTrace(r.rows[0].trace_id, r.rows[0].params.revision);
});
app.get('/api/artifacts/:id', async (req, reply) => {
  const a = (await db.query('SELECT * FROM artifacts WHERE id=$1', [(req.params as any).id]))
    .rows[0];
  if (!a) throw fail('Export not found', 404);
  const file = resolve(a.path);
  if (
    !file.startsWith(resolve(config.data, 'exports') + '/') &&
    !file.startsWith(resolve(config.data, 'exports') + '\\')
  )
    throw fail('Invalid artifact path', 500);
  await stat(file);
  reply
    .type(a.mime)
    .header(
      'Content-Disposition',
      `attachment; filename="stria-${a.id}.${file.split('.').at(-1)}"`,
    );
  return reply.send(await readFile(file));
});
app.post('/api/traces/:id/share', async (req) => {
  const s = await getTrace((req.params as any).id),
    value = token();
  await db.query('INSERT INTO shares(token,trace_id,revision) VALUES($1,$2,$3)', [
    value,
    s.id,
    s.revision,
  ]);
  return { token: value, url: `${config.publicUrl}/share/${value}`, revision: s.revision };
});
app.get(
  '/api/traces/:id/shares',
  async (req) =>
    (
      await db.query(
        'SELECT token,revision,revoked,created_at FROM shares WHERE trace_id=$1 ORDER BY created_at DESC',
        [(req.params as any).id],
      )
    ).rows,
);
app.delete('/api/shares/:token', async (req) => {
  await db.query('UPDATE shares SET revoked=true WHERE token=$1', [(req.params as any).token]);
  return { ok: true };
});
async function sharedRevision(value: string) {
  const r = await db.query<{ trace_id: string; revision: number }>(
    'SELECT trace_id,revision FROM shares WHERE token=$1 AND revoked=false',
    [value],
  );
  if (!r.rowCount) throw fail('Link revoked or not found', 404);
  return r.rows[0];
}
async function shared(value: string) {
  const row = await sharedRevision(value);
  return getTrace(row.trace_id, row.revision);
}
const marketQuery = z.object({ revision: z.coerce.number().int().positive(), signature });
// A single split route may open many different charts. Upstream requests are
// independently bounded and deduplicated by exact pool and execution minute.
const marketBudget = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
for (const route of ['/api/token-market', '/api/public/:token/token-market']) {
  app.get(route, { config: { rateLimit: { max: 24, timeWindow: '1 minute' } } }, async (req) => {
    const { token } = req.params as { token?: string };
    if (token) await sharedRevision(token);
    const { mint, at } = z
      .object({
        mint: z.union([z.literal('SOL'), pubkey]),
        at: z.coerce
          .number()
          .int()
          .min(1580000000)
          .max(Math.floor(Date.now() / 1000) + 60)
          .optional(),
      })
      .parse(req.query);
    return tokenMarket(mint, at);
  });
}
for (const route of ['/api/pool-reference', '/api/public/:token/pool-reference']) {
  app.get(route, { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (req) => {
    const { token } = req.params as { token?: string };
    if (token) await sharedRevision(token);
    const q = z
      .object({
        signature,
        path: z
          .string()
          .max(80)
          .regex(/^\d+(?:\.\d+)*$/),
        stage: z.enum(['0', '1']),
      })
      .parse(req.query);
    return poolReference(q.signature, q.path, q.stage === '1');
  });
}
async function marketTransaction(req: FastifyRequest, includeFailed = false) {
  const { revision, signature } = marketQuery.parse(req.query);
  const params = req.params as { id: string } | { token: string };
  const saved =
    'token' in params ? await sharedRevision(params.token) : { trace_id: params.id, revision };
  if (saved.revision !== revision) throw fail('This link opens only its saved revision.', 404);
  // Project just this transaction. A chart should never reload the investigation journal.
  const { rows } = await db.query<{ tx: Snapshot['transactions'][number] | null }>(
    `SELECT jsonb_path_query_first(snapshot, '$.transactions[*] ? (@.signature == $sig)',
      jsonb_build_object('sig', $3::text)) AS tx FROM revisions WHERE trace_id=$1 AND revision=$2`,
    [saved.trace_id, revision, signature],
  );
  const tx = rows[0]?.tx;
  if (!tx || (tx.failed && !includeFailed))
    throw fail('Transaction missing from this saved revision.', 404);
  await ensurePoolSwaps([tx]);
  return tx;
}
for (const path of ['/api/traces/:id', '/api/public/:token']) {
  app.get(path + '/market-swaps', marketBudget, async (req) => {
    const { actions, events, balances, poolDecoderVersion, warnings, transferFeeSchedules, nonce } =
      await marketTransaction(req, true);
    return { actions, events, balances, poolDecoderVersion, warnings, transferFeeSchedules, nonce };
  });
  app.get(path + '/market-replay', marketBudget, async (req) => {
    const { actionId } = z.object({ actionId: z.string().min(1).max(300) }).parse(req.query);
    return replayWithHistory(await marketTransaction(req), actionId);
  });
}
const stepQuery = z.object({
  event: z.string().min(1),
  revision: z.coerce.number().int().positive(),
  address: pubkey,
  offset: z.coerce.number().int().nonnegative().default(0),
});
async function evidenceSteps(s: Snapshot, q: z.infer<typeof stepQuery>) {
  const match = (c: Snapshot['coverage'][number]) =>
    c.checkedForEvent === q.event &&
    c.address === q.address &&
    c.comparison?.lastRevision === q.revision;
  if (!s.coverage.some(match))
    throw fail('Comparison is not available in this investigation.', 404);
  const pinned = s.revision === q.revision ? s : await getTrace(s.id, q.revision);
  const coverage = pinned.coverage.find(match);
  if (!coverage) throw fail('Saved comparison not found.', 404);
  return replayEvidence(pinned, coverage, q.offset);
}
app.get('/api/traces/:id/evidence-steps', async (req) =>
  evidenceSteps(await getTrace((req.params as { id: string }).id), stepQuery.parse(req.query)),
);
app.get('/api/public/:token/evidence-steps', async (req) =>
  evidenceSteps(await shared((req.params as { token: string }).token), stepQuery.parse(req.query)),
);
app.get('/api/public/:token', async (req) => {
  const s = await shared((req.params as any).token);
  return { snapshot: s, result: calculate(s) };
});
app.get('/api/public/:token/opening', readBudget, async (req, reply) => {
  const row = await sharedRevision((req.params as { token: string }).token);
  const q = z.object({ revision: z.coerce.number().int().positive().optional() }).parse(req.query);
  if (q.revision !== undefined && q.revision !== row.revision)
    throw fail('This link opens only its saved revision.', 404);
  reply.header('Cache-Control', 'private, no-store');
  return getCaseOpening(row.trace_id, row.revision);
});
app.get('/api/public/:token/journal', readBudget, async (req, reply) => {
  const row = await sharedRevision((req.params as { token: string }).token);
  return sendJournal(req, reply, row.trace_id, row.revision);
});
app.get(
  '/api/public/:token/preview',
  { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
  async (req, reply) => {
    const s = await shared((req.params as any).token);
    const { renderImage } = await import('./export.js');
    const bytes = await renderImage(s);
    reply.type('image/png');
    return bytes;
  },
);
if (existsSync('dist/web'))
  await app.register(staticFiles, { root: resolve('dist/web'), prefix: '/' });
app.get('/open-web', async (_req, reply) => reply.redirect(308, '/open-web/'));
app.get('/open-web/', async (_req, reply) => reply.sendFile('open-web/index.html'));
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
app.get('/share/:token', async (req, reply) => {
  const value = (req.params as { token: string }).token;
  const {
    rows: [s],
  } = await db.query(
    "SELECT r.revision, r.snapshot->>'title' AS title, r.snapshot->>'model' AS model FROM shares l JOIN revisions r ON r.trace_id=l.trace_id AND r.revision=l.revision WHERE l.token=$1 AND NOT l.revoked",
    [value],
  );
  if (!s) throw fail('Link revoked or not found', 404);
  let html = await readFile(
    existsSync('dist/web/index.html') ? 'dist/web/index.html' : 'apps/web/index.html',
    'utf8',
  );
  html = html.replace(
    '</head>',
    `<meta property="og:title" content="${escape(s.title)} · Stria"><meta property="og:description" content="Solana fund-flow investigation · revision ${s.revision} · ${s.model}"><meta property="og:image" content="${escape(config.publicUrl)}/api/public/${value}/preview"></head>`,
  );
  reply.header('Cache-Control', 'private, no-store').type('text/html');
  return html;
});
app.setNotFoundHandler(async (req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  if (existsSync('dist/web/index.html'))
    return reply.type('text/html').send(await readFile('dist/web/index.html', 'utf8'));
  return reply
    .code(404)
    .send({ error: 'Frontend is available at http://localhost:4311 during development' });
});
const riskTimer = scheduleReputationRefresh();
app.addHook('onClose', async () => {
  clearInterval(riskTimer);
});
await app.listen({ host: config.host, port: config.port });
console.log(`Stria API on ${config.host}:${config.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, async () => {
    await app.close();
    await boss.stop();
    await db.end();
    process.exit(0);
  });

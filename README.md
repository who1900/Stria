# Stria

Solana-native visual transaction investigations. TypeScript, React Flow, Fastify, PostgreSQL and a persistent pg-boss worker. Reads finalized mainnet data; no wallet connection, signing or trading.

## Run locally

Requires Node.js 22.15+ and npm. All project runtime data stays under `.stria/`.

```powershell
npm ci
npm run setup
npm run build
npm start
```

Open **http://localhost:4310**. `npm start` starts the local PostgreSQL database if needed, then the API and worker. `npm run dev` runs the Vite frontend at http://localhost:4311. Shut down the launcher with Ctrl+C. PostgreSQL persists between launches.

Configuration is read from `.env`, then `Stria.env`; existing process environment takes precedence. The supplied `Stria.env` is used directly. Never put API keys in frontend variables or commit either file. `.env.example` documents the settings. Leave `SOLANA_RPC_URL` blank to use the configured Helius key. Without a key, standard RPC works with visibly partial account history.

Chromium and FFmpeg run locally. `npm run setup` installs Chromium under `.stria/browsers`; FFmpeg is installed in `node_modules`. Set `FFMPEG_PATH` only to override that binary. Registry refresh is explicit: `npm run registry:sync`; the committed registry and its source hashes are used at runtime.

## Investigation workflow

1. Paste a transaction signature or wallet address (Solscan and Solana Explorer links also work). For a wallet, choose a transaction from its newest-first history; use **Load older transactions** to continue. Alternatively import raw RPC JSON / an exported Stria evidence bundle.
2. Select an exact transfer and the amount to attribute. Pick LIFO, FIFO or Haircut. These are allocation assumptions, not proof of which fungible coins moved.
3. Follow an account manually or run an automatic trace, depth 1–6. Set a research window; request, transaction, address and time limits bound each task. Wait for **Trace complete** or a stated stopping reason: the graph refreshes automatically and preserves unsaved title/layout edits. Partial results can be resumed against the same finalized cutoff.
4. Inspect transfers, decoded actions, raw responses, provenance, native/token-account balances, fees and compute units. Look up earliest decoded native funding separately. Price observations are time-bounded; unavailable prices stay unavailable.
5. Replay, seek, step backward, adjust the camera, move nodes, group owners, collapse swaps, filter assets and amounts, annotate and label addresses with sources. Display filters never alter accounting.
6. Save immutable revisions. Share a pinned read-only revision and revoke the link when needed. Export the evidence bundle, PNG, MP4, WebM or GIF from the same replay scene. The export window shows format, saved revision and progress; download the completed file there or from **Export ready** on the graph. Cancel or retry an export in the same window. Exporting an unchanged investigation does not create another revision.

## Implementation boundaries

- Accounting uses integer raw amounts and actual token accounts. SOL/WSOL backing is counted once. Unknown movements and missing history make attribution uncertain; reconciliation never invents a counterparty.
- Helius owner-aware history uses pagination, a frozen slot cutoff and failed transactions as well as successful ones. Early owner metadata and standard RPC have explicit completeness limits.
- Local IDLs decode supported instructions. Helius Parsed Events can supplement them only when program, instruction position, raw bytes and accounts match. Network/parser errors are visible. Mainnet captures are in `tests/fixtures`.
- Supported DEX examples: Jupiter routes including a split route, Raydium CLMM/CPMM, Orca, Meteora DLMM, Pump AMM and Pump.fun native sells with trade-event evidence. This is operation/version coverage, not a claim that every instruction of each protocol is decoded.
- Source-side bridge examples cover Wormhole message redemption, CCTP v1/v2 burn–mint, deBridge DLN / Mayan Swift v2 solver intents and historical Allbridge Core pool settlement. Declared destination IDs use each protocol's namespace. For deBridge DLN, the inspector can look up a matching order and display its provider-reported fulfillment transaction and amount. This lookup is separate from the saved Solana evidence. Other bridge exits show the declared destination and source-side evidence. Mayan Swift v1 is registry-decoded but its outbound scenario was not found in the bounded recent sample.
- Known Jito tips are observed facts. Coordination groups are hypotheses based on adjacent transaction indices, tips and a shared asset. They do not assert bundle membership or common ownership. No fabricated bundle IDs or exchange labels.
- Public Token-2022 transfers and explicitly encoded transfer fees are accounted for. Implicit extension fees, confidential transfers, unsupported hooks, arbitrary program-owned lamport changes, LP/lending semantics and ambiguous multi-asset swaps can remain unresolved. Those gaps are visible.
- Historical prices are optional DefiLlama observations within one hour of the event; at most 24 historical hourly buckets and 50 assets per request are queried. No-price events are not given zero-dollar values.
- Authentication is a **single-operator workspace**, not multi-tenant account isolation. Local passwordless access is loopback-only with Host/Origin checks. Non-loopback binding requires a password of at least 16 characters. For remote use, configure HTTPS through a reverse proxy and `PUBLIC_URL`; remote deployment has not been performed.

## Validation and maintenance

Local verification on 2026-11-17: production build and 27 focused checks passed. The earlier smoke checks missed interactive defects; the subsequent browser audit reproduced and fixed disappearing nodes, overlapping controls, restricted wallet history, stale revisions after tracing, pause/resume discontinuity and the missing final animation segment in exports. A real wallet-to-swap-to-bridge scenario was then exercised through automatic tracing, playback and downloaded MP4, WebM, GIF, PNG and evidence JSON files; export cancellation/retry and preservation of an unsaved title during tracing were checked separately. These results cover the exercised scenarios, not universal decoder completeness or a production security audit.

```powershell
npm test                 # focused model invariants and captured mainnet reconciliation
npm run build            # TypeScript plus production frontend
npm run test:e2e         # running local app; real cached/mainnet signature, access, replay and exports
npm run backup
npm run restore -- .stria/backups/<backup-directory>
```

The browser smoke test writes screenshots, videos and its report to `.stria/verification`. It creates verification investigations and uses bounded read-only provider calls. It decodes MP4/WebM/GIF with FFmpeg rather than trusting a successful job status. It is not a production load or penetration test.

Backups include investigation revisions, raw/parser evidence, labels/comments, share state, job records and checksum-verified export artifacts. Sessions and pg-boss execution leases are intentionally excluded. Restore refuses a non-empty destination database and marks interrupted jobs resumable. Set `DATABASE_URL` to a **new empty database** before restoring. `npx tsx scripts/verify-restore.ts <backup-directory>` restores into a newly created verification database and compares revision hashes; it never overwrites the working database. Keep sensitive backups private.

The supplied local database credentials are development defaults and bind to loopback. For a managed database set `DATABASE_URL` and manage its credentials and retention separately. Apply database DDL through `migrate()` at startup; current V1 tables are additive. Backups are logical versioned JSON plus artifacts, not PostgreSQL physical backups.

## Source layout

- `packages/core`: normalized evidence, IDL decoding, reconciliation and allocation models.
- `apps/api`: provider adapters, immutable revisions, authenticated API, durable queue and exports.
- `apps/web`: graph projection, inspector and deterministic replay view shared with export.
- `scripts`: local startup, registry sync, backup/restore and bounded verification.
- `data/registry.json`: protocol descriptors, authoritative source URLs/hashes and Jito tip accounts.

Original design decisions: [STRIA_AUDIT_AND_PLAN.md](STRIA_AUDIT_AND_PLAN.md). Decoder definitions are derived from the linked upstream protocol IDLs and retain source attribution. Follow their upstream licenses when redistributing those definitions.

## Bulk address catalog

The API loads the bundled mainnet catalog in memory and attaches exact address matches to each investigation. Wallet history shows directory names for counterparties. In the graph, open an account or transfer to inspect the source and any additional labels. Exchange labels include historical third-party attributions. NFT labels identify published programs. Incident exposure and cross-chain delivery require independent transaction evidence.

Run `npm run registry:addresses` with Python 3.11+ and Git to refresh every configured directory in one pass. The importer pins GitHub sources to commits, records source hashes, validates 32-byte base58 keys and atomically replaces `data/address-catalog.json.gz` after a successful run. Restart the API and worker to load the refreshed file. Saved explicit revisions retain their labels.

### Solana address warnings

Stria ships an offline reputation snapshot. While the API runs, it checks for a refresh once the snapshot is 24 hours old. A failed sync keeps the last complete snapshot and retries on the next hourly check. Run `npm run registry:reputation` to refresh immediately (Git and Python 3.11+). The API and worker load a successful replacement on the next request. The network status panel lists the last successful check, source revisions and counts; a check date is distinct from the age of the evidence.

The Solana Explorer known-scam list and the Bitquery investigation support confirmed warnings. The public **kumar-myself/chainabuse** archive supplies complaints, restricted to reported addresses explicitly marked Solana. Archive snapshots can lag the original service. Links lead to the original complaint when an ID exists, otherwise to the address's Chainabuse page. The SolPhishHunter phishers column supplies research findings. Phantom and Solflare publish blocked NFT mints (Solflare also lists compressed-NFT trees). Jupiter supplies token mints with explicit scam, fake or impersonation reasons. Asset warnings apply to the listed address only. The saved investigation stores its matching evidence; newly opened latest investigations pick up source additions and removals.

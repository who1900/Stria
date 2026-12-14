# Stria

**Instruction-level Solana transaction forensics, zero look-ahead market replay, and publishable investigation media.**

Paste any Solana wallet address, transaction signature, Solscan URL, or Solana Explorer URL. Stria decodes raw outer and inner CPI instructions across 35 exchange programs and 7 cross-chain bridges, reconciles integer balances down to Token-2022 transfer fees, benchmarks execution against closed 1-minute CoinGecko candles, and turns multi-hop investigations into standalone reports and shareable media.

## Live Demo

- **Web App:** [https://stria.baqbaq.world](https://stria.baqbaq.world)
- **Repository:** [https://github.com/who1900/Stria](https://github.com/who1900/Stria)

No login or pre-configured sample is required. Enter any Solana wallet address, transaction signature, or explorer link to start investigating immediately.

## Screenshots

| Zero Look-Ahead Market Replay | Token Market Cards & On-Chain Age |
| :---: | :---: |
| ![Zero Look-Ahead Market Replay](docs/screenshots/split-route-market-replay.png) | ![Token Market Cards](docs/screenshots/token-market-card.png) |

| Multi-Hop Attribution (LIFO / FIFO / Haircut) | Standalone Offline HTML Report |
| :---: | :---: |
| ![Multi-Hop Attribution](docs/screenshots/follow-funds-attribution.png) | ![Standalone Offline HTML Report](docs/screenshots/payment-report-html.png) |

## Why Stria

Standard block explorers display flat token transfers and approximate spot prices. Analysts, researchers, and crypto media teams need deterministic integer accounting and reproducible visual evidence across Solana's long tail of aggregators, proprietary AMMs, and Token-2022 assets.

- **Instruction-Level + Balance-Reconciled Truth Engine:** Decodes outer and inner CPI instructions against pinned Anchor/Rust IDLs and verified layouts across **35 Solana exchange programs** (Jupiter split routes, Jupiter RFQ v1/v2, Raydium AMM/CPMM/CLMM/LaunchLab, Orca, Meteora DLMM/DAMM/DBC, Pump.fun / Pump AMM, Manifest, Phoenix, SolFi, Lifinity V2, BisonFi, ZeroFi, Deriverse, HumidiFi, Sanctum) and **7 bridge protocols** (Wormhole, CCTP v1/v2, deBridge DLN, Mayan Swift v1/v2, Allbridge Core). Reconciles every leg in exact integer raw units, accounting for Token-2022 `transferFeeConfig` deductions and WSOL wrap/unwrap lifecycles. Verified by **231 unit tests**.
- **Zero Look-Ahead Market Replay + Prop-AMM Vault Reconstruction:** Benchmarks every swap leg and input-weighted split route strictly against the **last closed 1-minute CoinGecko candle** prior to transaction execution, eliminating look-ahead bias. When a trade routes through proprietary AMM pools not yet indexed externally (such as SolFi or Lifinity V2), Stria automatically reconstructs closed 1-minute candles directly from finalized on-chain vault history via Helius.
- **Token Market Cards & Anti-Spoofing Layer:** Clicking any token opens a live market card pairing CoinGecko price, Market Cap vs. FDV, indexed Solana pool liquidity, 24h volume, and historical USD/pair charts with on-chain mint initialization verification (`initializeMint` / `initializeMint2`), lookalike ticker alerts, multi-source Solana address risk feeds, and a strict raster magic-byte image proxy that protects investigator IPs from token issuers.
- **Three Deterministic Attribution Models on Mixed Balances:** Switch instantaneously between **LIFO**, **FIFO**, and **Haircut** attribution through a single chronological reducer with explicit slot-coverage tracking, without re-fetching chain history.
- **Investigation Desktop to Publishable Media:** Trace fund flows up to **9 hops**, run wallet-to-wallet path discovery, annotate the canvas with typed evidence notes (`Observation`, `Model estimate`, `Hypothesis`), apply source-backed address labels, group owners, lock immutable revisions, publish pinned read-only `/share/:token` links, render animated Replays, and export **standalone offline HTML reports** (with embedded `.ndjson.gz` evidence journals), **MP4 / WebM / GIF / PNG**, and **Evidence JSON**.

## What's new since Dec 1, 2026

Stria's base graph workspace was created in November 2026. All of the following **Market Replay**, **CoinGecko market intelligence**, **35-program decoding**, and **multi-hop reporting** features were built specifically from **December 3–7, 2026** (commits `a000145` through `b1ad558`):

- **Zero Look-Ahead Market Replay (`apps/api/market-replay.ts`, `apps/web/src/MarketReplay.tsx`, `MarketChart.tsx`, `PoolPanel.tsx`):** Instruction-by-instruction execution auditing across 35 Solana venues and input-weighted split routes, benchmarked against completed 1-minute CoinGecko pool OHLCV candles plus automatic Helius vault-history candle reconstruction (`apps/api/pool-reference.ts`) for unindexed proprietary AMMs.
- **Token Market Cards & Image Proxy (`apps/api/token-market.ts`, `token-metadata.ts`, `token-image.ts`, `apps/web/src/TokenMarket.tsx`, `ExecutionChart.tsx`):** Batch Solana token enrichment, live CoinGecko valuation metrics, historical USD and simultaneous pair-ratio charts, verified `initializeMint` / `initializeMint2` token age, lookalike ticker warnings, and magic-byte verified CDN proxying.
- **Multi-Hop Proceeds & Source Tracing (`packages/core/sale-alerts.ts`, `reverse-trace.ts`, `apps/web/src/payment-report.ts`):** Chronological LIFO, FIFO, and Haircut lot accounting across intervening spends, post-swap proceeds tracking (`Follow funds` / `Check later transfers`), wallet-to-wallet path discovery, and standalone offline HTML report generation.

## How CoinGecko API is used

Stria integrates CoinGecko API (`pro-api.coingecko.com/api/v3/onchain` for Pro/Analyst, `api.coingecko.com/api/v3/onchain` for Demo, with automatic fallback to public `api.geckoterminal.com/api/v2` when no key is set) via `apps/api/gecko.ts`:

1. **Pool 1-Minute OHLCV (`apps/api/market-replay.ts`):** Queries `/networks/solana/pools/{pool}/ohlcv/minute?currency=token&token=base&aggregate=1`, verifies both `meta.base.address` and `meta.quote.address` against the decoded swap mints, and excludes the active unclosed minute (`candle.time + 60 <= txTime`) so post-swap trades never contaminate execution benchmarks.
2. **Batch Long-Tail Token Resolution (`apps/api/token-metadata.ts`):** Calls `/networks/solana/tokens/multi/{addresses}` in batches of up to 30 exact case-sensitive Solana mints (keeping native `SOL` distinct from `WSOL` and capturing `coingecko_coin_id`), with fallback to `https://tokens.coingecko.com/solana/all.json`.
3. **Token Market Cards & Historical Series (`apps/api/token-market.ts`):** Queries `/networks/solana/tokens/{mint}` (live USD price, Market Cap, FDV, indexed Solana pool liquidity, 24h volume), `/coins/solana` (native SOL metrics), `/networks/solana/tokens/{mint}/ohlcv/minute?currency=usd`, and `/coins/{coinId}/market_chart/range?vs_currency=usd&precision=full`.
4. **Provider Attribution & Privacy (`apps/web/src/MarketChart.tsx`, `TokenMarket.tsx`, `TokenIcon.tsx`, `apps/api/token-image.ts`):** Displays direct CoinGecko / GeckoTerminal attribution links wherever market data or charts appear, and proxies token logos strictly from `coin-images.coingecko.com`, `assets.coingecko.com`, and `assets.geckoterminal.com`.

## How Solana is used

Stria treats finalized Solana mainnet transaction and account state as ground truth (`apps/api/provider.ts`, `packages/core/normalize.ts`):

- **Finalized Chain & Owner-Aware History:** Uses JSON-RPC `getTransaction`, `getBlock`, `getMultipleAccounts` (resolving active Token-2022 `transferFeeConfig` schedules), and Helius `getTransactionsForAddress`, `getAssetBatch`, and Parsed Events with deterministic slot/index/instruction ordering and frozen cutoffs.
- **Pinned-IDL CPI Decoding & Integer Math:** Parses outer and inner instructions across 35 Solana exchange programs and 7 cross-chain bridges, reconciling raw integer transfers, fees, Jito tips, and System Program durable nonces against pre/post account balances.
- **On-Chain Mint Provenance & Vault Reconstruction:** Scans earliest `initializeMint` / `initializeMint2` records for verified token creation timestamps and reconstructs closed 1-minute OHLCV candles from finalized vault swaps when external pool history is unavailable.
- **Address Catalog & Risk Intelligence:** Bundles committed mainnet address labels and multi-source Solana warning registries (Solana Explorer, Chainabuse, SolPhishHunter, Phantom, Solflare, Jupiter) matched in memory against every participant address.

## Architecture

```text
[ Any Solana Wallet / Tx Signature / Solscan / Solana Explorer URL ]
                                 |
                                 v
+------------------------------------------------------------------+
| 1. Truth Engine (Solana RPC + Helius)                            |
|    - Pinned-IDL outer & inner CPI decoder (35 programs, 7 bridges)|
|    - Integer reconciliation (Token-2022 fees + WSOL + nonces)    |
+------------------------------------------------------------------+
                                 |
                                 v
+------------------------------------------------------------------+
| 2. Market & Attribution Engine (CoinGecko + Helius Vault)        |
|    - Zero look-ahead closed 1m pool OHLCV benchmarking           |
|    - Automated prop-AMM vault 1m candle reconstruction           |
|    - Chronological LIFO / FIFO / Haircut lot reducer             |
+------------------------------------------------------------------+
                                 |
                                 v
+------------------------------------------------------------------+
| 3. Token Market Cards & Risk Layer                               |
|    - Live price, MC vs FDV, pool liquidity, 24h volume           |
|    - Verified mint creation age, lookalike & risk warnings       |
|    - Server-side raster magic-byte image proxy                   |
+------------------------------------------------------------------+
                                 |
                                 v
+------------------------------------------------------------------+
| 4. Investigation Desktop & Publishing Pipeline                   |
|    - 9-hop graph + path discovery + typed canvas notes & labels  |
|    - Immutable revisions & pinned read-only /share/:token links  |
|    - Animated Replay, MP4 / WebM / GIF / PNG, Evidence JSON,     |
|      Standalone offline HTML report with .ndjson.gz journal      |
+------------------------------------------------------------------+
```

### Source Layout

- `packages/core`: Normalized evidence model, pinned-IDL decoders, balance reconciliation, and LIFO/FIFO/Haircut lot reducers.
- `apps/api`: Fastify API, pg-boss worker, Solana/Helius/CoinGecko adapters, immutable revisions, reputation feeds, and Chromium + FFmpeg exports.
- `apps/web`: React Flow investigation desktop, Market Replay, Token Market Cards, animated Replay, and standalone HTML report generator.
- `scripts`: Local startup, registry sync, backup/restore, and end-to-end verification.
- `data/registry.json`: Protocol descriptors, pinned source hashes, and Jito tip accounts.

## Run locally

Requires **Node.js 22.15+** and `npm`. All runtime data (including embedded PostgreSQL and Chromium) stays under `.stria/`.

```powershell
git clone https://github.com/who1900/Stria.git
cd Stria
copy .env.example .env
npm ci
npm run setup
npm run build
npm start
```

Open **http://localhost:4310** (`npm run dev` starts the Vite dev server on `http://localhost:4311`).

Configuration is read from `.env`, then `Stria.env` (never commit either file or put keys in frontend variables). See [.env.example](.env.example) for all settings (`HELIUS_API_KEY`, `COINGECKO_API_KEY`, `COINGECKO_API_PLAN`, `SOLSCAN_API_KEY`, `DATABASE_URL`). Without `COINGECKO_API_KEY`, Market Replay and Token Market Cards automatically use CoinGecko's public GeckoTerminal API; set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN=pro` (or `demo`) for CoinGecko API access.

## Validation

```powershell
npm test        # 231 unit tests: IDL decoders, Token-2022/WSOL math, CoinGecko market parsing, LIFO/FIFO/Haircut reducers
npm run build   # TypeScript typecheck + production Vite bundle
npm run test:e2e # End-to-end browser verification: investigation flow, replay, and MP4/WebM/GIF/PNG/JSON exports
```

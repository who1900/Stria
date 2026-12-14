# Stria

Solana-native visual transaction investigations, swap execution audits, and shareable forensic reports. Built with TypeScript, React Flow, Fastify, PostgreSQL, and a persistent pg-boss worker. Reads finalized mainnet data; no wallet connection, signing, or trading.

**Live demo:** [https://stria.baqbaq.world](https://stria.baqbaq.world/) · [Open reference Jupiter split-route investigation](https://stria.baqbaq.world/?tx=rCcnjtvvY8QejTmLz92wqv7URK6vucgTfEi5TWfnUJztPBnt9f3HfwTsKqpeVy7A45EgUZj33ruQP5twsCBjNa9)

## Screenshots

| Split-route Market Replay (CoinGecko 1m OHLCV) | Token Market Card (CoinGecko + On-Chain Age) |
| --- | --- |
| ![Split-route Market Replay](docs/screenshots/split-route-market-replay.png) | ![Token Market Card](docs/screenshots/token-market-card.png) |

| Post-swap Attribution (LIFO / FIFO / Haircut) | Standalone Offline HTML Payment Report |
| --- | --- |
| ![Post-swap Attribution](docs/screenshots/follow-funds-attribution.png) | ![Payment Report HTML](docs/screenshots/payment-report-html.png) |

## What's new since Dec 1, 2026

Stria's base graph workspace was built in November 2026. All of the following **Market Replay**, **CoinGecko market intelligence**, **35-program decoding**, and **multi-hop proceeds/source reporting** capabilities were built specifically from **December 3–7, 2026** (commits `a000145` through `b1ad558`):

- **Market Replay (`apps/api/market-replay.ts`, `apps/web/src/MarketReplay.tsx`, `MarketChart.tsx`, `PoolPanel.tsx`)**: Breaks down single swaps and multi-stage Jupiter split routes instruction-by-instruction, reconciles integer fills and fees against `SwapEvent`/`SwapsEvent`, and plots execution rates against completed 1-minute CoinGecko pool OHLCV candles (and input-weighted closes for split routes).
- **Token Market Cards (`apps/api/token-market.ts`, `apps/web/src/TokenMarket.tsx`, `ExecutionChart.tsx`)**: Clickable token icons open a market card combining CoinGecko live USD price, market cap vs. FDV, indexed Solana pool liquidity, 24h volume, verified on-chain mint initialization age, lookalike ticker warnings, and time-bounded historical USD / pair charts.
- **Long-Tail Solana Token Enrichment & Image Proxy (`apps/api/token-metadata.ts`, `apps/api/token-image.ts`)**: Batch-resolves mint metadata and `coingecko_coin_id` links via CoinGecko on-chain endpoints (and `tokens.coingecko.com/solana/all.json`) while serving token logos through a strict CDN/magic-byte proxy that protects investigator IPs from token issuers.
- **35-Program Venue Decoding & Vault Reconstruction (`packages/core/pool-swaps.ts`, `apps/api/pool-reference.ts`)**: Decodes published IDLs and labeled inferred layouts across 35 Solana exchange programs—including AMMs/CLMMs, Manifest and Phoenix order books, proprietary AMMs (SolFi, Lifinity V2, BisonFi, ZeroFi, Deriverse, HumidiFi), Jupiter RFQ v1/v2, and Sanctum staking—with an automatic Helius finalized-vault fallback that reconstructs up to 3 closed 1-minute candles when a pool has no indexed provider chart.
- **Multi-Hop Proceeds & Source Tracing (`packages/core/sale-alerts.ts`, `reverse-trace.ts`, `apps/web/src/payment-report.ts`)**: Follows post-swap receipts forward (`Follow funds` / `Check later transfers`) and traces asset origins backward across mixed balances under LIFO, FIFO, and Haircut models, producing standalone offline HTML reports (with compressed `.ndjson.gz` evidence journals), pinned read-only `/share/:token` links, and MP4/WebM/GIF/PNG exports.

## How CoinGecko API is used

Stria integrates CoinGecko API (`pro-api.coingecko.com/api/v3/onchain` for Analyst/Pro, `api.coingecko.com/api/v3/onchain` for Demo, or public GeckoTerminal `api.geckoterminal.com/api/v2` when no key is set) via `apps/api/gecko.ts`:

- **Pool 1-Minute OHLCV (`apps/api/market-replay.ts`)**: Fetches `/networks/solana/pools/{pool}/ohlcv/minute?currency=token&token=base&aggregate=1`, validates both `meta.base.address` and `meta.quote.address` against the decoded swap mints, and excludes in-progress candles (`candle.time + 60 <= txTime`) so post-execution trades never leak into the reference close.
- **Batch Token Identity (`apps/api/token-metadata.ts`)**: Calls `/networks/solana/tokens/multi/{addresses}` in batches of up to 30 case-sensitive Solana mints (preserving native `SOL` vs. `WSOL` separation), falling back to `https://tokens.coingecko.com/solana/all.json`.
- **Token Market Cards & Historical Quotes (`apps/api/token-market.ts`)**: Queries `/networks/solana/tokens/{mint}` (price, market cap, FDV, indexed Solana liquidity, 24h volume), `/coins/solana` (native SOL global metrics), `/networks/solana/tokens/{mint}/ohlcv/minute?currency=usd`, and `/coins/{coinId}/market_chart/range?vs_currency=usd&precision=full` to plot historical USD and simultaneous pair-ratio series.
- **Attribution & Privacy (`apps/web/src/MarketChart.tsx`, `TokenMarket.tsx`, `TokenIcon.tsx`)**: Displays clickable CoinGecko / GeckoTerminal attribution links wherever market data or pool charts appear, and proxies token images strictly from `coin-images.coingecko.com`, `assets.coingecko.com`, and `assets.geckoterminal.com`.

## How Solana is used

Stria reads finalized Solana mainnet state directly over JSON-RPC and Helius (`apps/api/provider.ts`, `packages/core/normalize.ts`):

- **Finalized Chain & Owner-Aware History**: Uses `getTransaction`, `getBlock`, `getMultipleAccounts` (to resolve active Token-2022 `transferFeeConfig` schedules), and Helius `getTransactionsForAddress`, `getAssetBatch`, and Parsed Events with explicit slot-coverage tracking and frozen cutoffs.
- **Instruction & Route Reconciliation**: Decodes outer and inner CPI instructions against pinned Anchor/Rust IDLs across 35 exchange programs, bridges (Wormhole, CCTP v1/v2, deBridge DLN, Mayan Swift v2, Allbridge Core), Jito tips, and System Program durable nonces, reconciling integer raw units against pre/post token and lamport balances.
- **On-Chain Fallback & Attribution Models**: Reconstructs missing minute candles directly from finalized Helius vault trade history for unindexed proprietary pools, verifies mint creation via earliest `initializeMint`/`initializeMint2` records, and runs deterministic LIFO, FIFO, and Haircut lot models across multi-hop transfers with bundled Solana address reputation feeds.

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

1. Paste a transaction signature or wallet address (Solscan and Solana Explorer links also work). A wallet opens its transfer map with the amount threshold and the number of checked transactions above the graph. Use **Load older** to extend that interval or **Wallet history** to inspect individual transactions.
2. Select an exact transfer and the amount to attribute. Pick LIFO, FIFO or Haircut. These are allocation assumptions, not proof of which fungible coins moved.
3. Follow an account manually or run an automatic trace. The default is 3 hops and the maximum is 9. Set a research window and resume partial results on the same saved map. **Find connection** searches recorded paths between wallets, with up to 8 intermediate wallets per segment.
4. Inspect transfers, decoded actions, raw responses, provenance, native/token-account balances, fees and compute units. Look up earliest decoded native funding separately. Price observations are time-bounded; unavailable prices stay unavailable.
5. Replay, seek, step backward, adjust the camera, move nodes, group owners, collapse swaps, filter assets and amounts, annotate and label addresses with sources. Display filters never alter accounting.
6. Save immutable revisions or share a pinned read-only revision. A selected connection opens **Selected path report** in Export. Its offline HTML includes the observed payment, all three estimates for the selected path and for all recorded paths from its source, the source signatures, and the calculation journal. The payment report, printable board, evidence bundle and visual exports are also available.

## Market Replay

Market Replay is a separate December 2026 addition to Stria. Open a swap in the inspector to compare each execution with the last completed one-minute candle in the preceding 30 minutes. A gap means the reference can be older than one minute. The execution marker and chart use quote tokens per base token. Volume uses the quote token. Price differences alone cannot establish market impact.

### Follow a real Jupiter route

Run `npx tsx scripts/check-market-route.ts` against the local server on port 4310 with Chromium, Solana history and CoinGecko Pro configured. It creates a case and checks the nine stages below in a mobile viewport.

[Open the split purchase](https://stria.baqbaq.world/?tx=rCcnjtvvY8QejTmLz92wqv7URK6vucgTfEi5TWfnUJztPBnt9f3HfwTsKqpeVy7A45EgUZj33ruQP5twsCBjNa9) and choose **Start investigation**.

1. Select Orca or Meteora. The branches share a WSOL account and both feed stage 3. Stage numbers follow instruction order. The map initially focuses on the route. **Show all transfers** restores ancillary movements.
2. Open PumpSwap. The two branches supplied 0.124444468 WSOL, including a separate 0.000571523 WSOL fee. The pool received 0.123872945 WSOL. The wallet received 420,367.874421 Jamu. The chart marks the pool exchange ratio. Open the fee disclosure for the rate including separate debits.
3. Choose **Follow funds** and **Check later transfers**. Continue if the last slot is incomplete. Select the Jamu payment to open the sale 264 seconds later. The sale returned 6.977913 USDC in two credits. These figures exclude transfers outside the route.
4. Check the USDC history and open the 6.698766 USDC payment. The next transaction exchanges USDC for WSOL, unwraps it and buys QMARKETS on the Pump.fun curve. Each click keeps the same investigation. On small screens, expand the inspector to see the chart.

The inspector follows token accounts and executed instruction order, including shared accounts and nested routes. It shows possible contributions when funds mix. Bounds across payments cannot be summed independently. LIFO, FIFO and Haircut start from the specified full receipt. Separate credits to the same account share the history lookup but have their own estimates. A missing or unmatched pool leaves a gap. Missing CoinGecko candles leave the observed transfers and rate available.

Market Replay recognizes specific instructions across 35 exchange programs, including Manifest and Phoenix order books. The inspector links the instruction source where available and labels inferred layouts per execution. Jupiter event reconciliation is shown separately. The exact market still needs matching instruction accounts and executed transfers. Jupiter RFQ v1/v2 fills show the maker, executed amounts and onward receipt. A compatible Order Engine layout is flagged as inferred. Supported Sanctum stake deposits and redemptions show the stake pool, mint or burn, fees and any verified retained amount. Neither settlement has a trading pool candle. These adapters extend Market Replay. They do not establish common ownership or automatic cross-asset attribution. Native SOL uses the WSOL market identifier only for the chart lookup.

Reloading the current browser tab restores the selected transaction and stage without creating a case revision. A separately opened link uses the saved investigation's default selection.

### Recheck Jupiter coverage

Run `npx tsx scripts/check-jupiter-coverage.ts CAPTURE_DIR PREVIOUS_JSON tests/fixtures/jupiter-fee-schedules.json` from the repository root. Supply the four original jsonParsed arrays named Jupiter1.json through Jupiter4.json. The comparison checks the capture digest and reports gains and losses by signature. The raw capture stays local.

On the December 3 development sample (SHA-256 `99336a8cb76d09ddaf786367dd762697bececc87feeecce798db6adeb31b1741`), the route check improved from 233 to 393 and now 396 of 400. The same 396 pass the additional checks for invocation count, planned stage count and reachability. Four transactions contain no Jupiter route instruction. The 397 Jupiter invocations contain 789 decoded stages. Including executions outside those routes brings the total to 887. The initial decoder used exclusively documented layouts in 130 transactions. The December 4 update raises this to 169. This measures connectivity on the development capture, not network-wide accuracy or chart availability.

On December 4 the venue decoders switched 87 Jupiter stages to published layouts. These cover [Byreal](https://github.com/byreal-git/byreal-clmm/blob/6863b33fd0f7874f722e58fe8191009b6061de5d/idl/byreal_clmm.json), [Fusion](https://github.com/DefiTuna/fusionamm-sdk/blob/683c52d6e9f29b7a696877f798c8bb2bfb439893/target/idl/fusionamm.json), [Deriverse](https://github.com/deriverse/jupiter-deriverse/blob/38d14f2c4844b4a1b0aaa6c09e929237da7c5736/jupiter-deriverse/src/lib.rs), the canonical program metadata for Hadron and Riptide, and the program-owned Anchor IDL for PancakeSwap. The documented Archer format is distinct from its inferred legacy format. PancakeSwap and Jupiter have separate Anchor IDL and upgrade authorities. Their IDL content hashes are pinned in the source.

Stria decodes the complete Jupiter plan and checks the actual program, mints and integer amounts against SwapEvent or SwapsEvent in the same invocation. A router adapter name can be shared by different programs. The event identifies the program, not the pool. All 265 remaining inferred Jupiter stages in the original capture match both amounts exactly. They still affect 227 transactions. Run `npx tsx scripts/pin-jupiter-schema.ts` to reproduce the committed wire schema from the pinned publication. A changed hash requires review. Runtime decoding is offline.

The second capture (SHA-256 `415c975dabb0faf2bc589a206cbf27ea2d74787b93f136bd2a7fcfff3403e41f`) contains four disjoint batches of 100 successful transactions mentioning Jupiter, sampled 6,200 slots apart from finalized slot 477080438. Fifteen contain no route. Version `3cd09a5` connected 353 of the 385 transactions with routes.

The next decoder restores 22 missing venue paths (including an SPL batch on Flint) and two round trips with separate DLMM host rebates. Eight other transactions executed a Manifest branch with zero input and output. The book instruction, both SPL transfers and the Jupiter event agree. Market Replay shows the actual credit to a different account of the same trader, with balance checks on all three accounts. The original `strict` metric still requires a positive fill per planned step. The separate `accounted` metric also accepts these independently verified zero executions.

| Capture | Transactions with routes | Strict before → after | Accounted | Strict using published layouts only | Transactions with balance warnings |
| --- | ---: | ---: | ---: | ---: | ---: |
| First 400 | 396 | 396 → 396 | 396 | 169 | 0 |
| Second 400 | 385 | 353 → 377 | 385 | 141 | 0 |
| Independent 400 | 386 | 379 → 381 | 381 | 218 | 4 |

Connectivity, amount agreement and evidence for the pool address are separate checks. Two Phoenix fills and one Archer fill reconcile to whole lots. Two newly decoded Orca V1 executions spent less than their instruction limits. These five cases have separate comparison labels. All 35,311 RPC account and asset pairs in the original 800 reconcile, including seven transactions retaining inferred rent refund warnings.

The independent capture (SHA-256 `6eb43c9bcdd6466b80cd697164102fe01b8bd5cffcdc1fab2ac583d023f94b76`) starts at finalized slot 477084787 with the same spacing and no overlapping signatures. Use each capture's own fee schedule file. Five transactions still lack complete paths (BinaryFi twice, Obsidian, Hylo and Jupiter Lend). One Pump AMM amount differs. Three temporary WSOL accounts and one SOL balance pair retain warnings. All these limitations were present in the baseline. Of the 14 transactions outside the denominator, one invokes Jupiter to create a token account. Its discriminator remains unclassified by the benchmark. No previously strict transaction was lost in any capture.

### Follow-up on 2,000 distinct finalized transactions

The following results supersede the three captures above. The original ten exceptions now reconcile. BinaryFi and Obsidian layouts remain inferred. Hylo and Jupiter Lend show the collateral pair or lending market. Native accounting separates funded WSOL, remaining principal and rent. Inferred returns retain a warning. [Pump cashback](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_CASHBACK_README.md) accrued to an accumulator is separate from a payment to the trader.

| Sample | With routes | Positive fills throughout | Including proven zero fills | Also matched amounts and balances |
| --- | ---: | ---: | ---: | ---: |
| Original 1,200 | 1,167 | 1,159 | 1,167 | 1,167 |
| Additional 400 used for development | 391 | 391 | 391 | 391 |
| Independent 400 | 388 | 382 | 383 | 379 |

These checks measure agreement with observed transfers, events and balances. In the original sample 637 routes use at least one inferred layout and ten transactions include inferred refunds. The fourth capture (SHA-256 `ab40f68204de782ef06d99452253c3c0ea5a8026315b6ffb40d7e98f1daeb76b`) prompted further changes. One extended plan still lacks an exact schema. Its two executions match separate Jupiter events and the inspector retains the plan warning.

The independent capture (SHA-256 `92be261aeeaeca581d255ac1d432d95b57a8efe59db13e27cb268ed62e8efc66`) has nine distinct exceptions. Five routes are incomplete (Denali, native unwraps and a liquid staking conversion). Three input budgets differ from fills on Manifest and Phoenix. Three transactions have residual balances, including two of the incomplete routes. No previously strict route was lost.

The inspector shows System Program nonce operations separately. An initial advance alone identifies a candidate. **Check nonce history** compares the message hash with the [durable nonce](https://solana.com/docs/core/transactions/durable-nonces) derived from prior chain history. Missing evidence remains inconclusive. A failed transaction can still consume a nonce.

### Decoder 13 · transaction audit

The map, Market Replay and standalone payment report distinguish a continuous path, matched execution amounts, reconciled balances and inferred evidence. A linked credit can still contain other funds. Where attribution cannot cross a conversion, inspect the credit and start a separate trace. An unknown share has no numerical estimate.

The decoder keeps physical fills separate when Jupiter reports a combined execution. It checks order budgets against fills, counts withheld Token-2022 fees on fee payments, checks direct SOL payments before inferring another fee, and handles verified mint/burn settlements. New coverage includes Perena Numeraire, Hylo stable-to-lever EXO, BinaryFi variants and older Denali layouts. Inferred layouts remain labelled. A Manifest self-match with zero debit cannot establish a transfer from the preceding swap.

Each row below counts unique successful mainnet transactions containing at least one Jupiter route. The denominator includes omitted routes. A match requires every invocation, including any proven zero execution, to pass connectivity, amount and balance checks. It does not establish wallet ownership, exhaustive history, exact attribution or independent certification of an inferred layout.

| Capture | Transactions | With routes | Previous decoder | First check during audit | Final replay |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original six series | 2,400 | 2,336 | 2,329 | 2,336 | 2,336 |
| Diagnostic | 400 | 391 | 386 | 390 | 390 |
| First control | 800 | 784 | 731 | 732 | 784 |
| Second control | 800 | 795 | 758 | 784 | 788 |
| Last control | 800 | 780 | 736 | 763 | 763 |

The first two controls informed subsequent changes. The last control was scored before inspection. A later compatibility fix restored Orca action ownership on saved maps. Replaying the same data preserved the coverage result. These time-separated captures share protocols and market activity. The combined score is a regression measure. Of 5,061 matches, 2,625 include an inferred venue layout. Four of 226,380 account/asset comparisons remain unresolved across two transactions. Both transactions fail the gate.

Replaying saved decoder 10 records retained 48,887 previous events and added four. One obsolete synthetic Pump buyback duplicated an observed System payment. Its notes follow the recorded payment. A trace seeded on the obsolete fee requires a new selection because the original payer was incorrect.

Run the offline audit from the repository root. The capture folder contains numbered Jupiter*.json arrays of jsonParsed RPC responses. Preserve large integer quantities as decimal strings. Supply the captured Token-2022 schedules in the accounts field of the fees file.

```sh
npm run --silent audit:routes -- CAPTURE_DIR - fees.json > baseline.json
npm run --silent audit:routes -- CAPTURE_DIR baseline.json fees.json > replay.json
npm run --silent audit:routes -- NEW_DIR - new-fees.json baseline.json > independent.json
```

Additional trailing reports exclude already studied signatures. A baseline comparison checks signatures, capture hashes and available fee hashes. Lost coverage or an RPC ledger mismatch causes a nonzero exit. Inspect failureGroups even on a successful run. A new incomplete route can have balanced accounts. Each eligible invocation also exercises all three allocation models from its first positive transfer debit. The script checks numerical bounds and records unknown shares separately. CI runs offline fixtures, including rejection of overlapping samples and a one-unit discrepancy.

### Decoder 10 · follow-up on 2,400 transactions

The nine exceptions above now reconcile. Reverse Denali swaps retain an inferred layout label. [The Vault](https://github.com/SolanaVault/liquid-unstaker-client/blob/b4ab3ee905e1d4505cea6ce714281db53091d2f9/programs/liquid-unstaker/idls/liquid_unstaker.json) uses the BuyLst accounts. Direct reserve returns, including [Jupiter Perps](https://idl.solana.com/api/idl?programId=PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu) request closures, retain an inference warning. Phoenix and Manifest show the unspent budget only when matching fills support the calculation. WSOL accounting follows withdrawals and repeated account creation in execution order. Self-transfers preserve the lot order.

| Sample | With routes | Positive fills throughout | Including proven zero fills | Matched amounts and balances before → after |
| --- | ---: | ---: | ---: | ---: |
| Previous 2,000 | 1,946 | 1,937 | 1,946 | 1,937 → 1,946 |
| Independent 400 | 390 | 379 | 384 | 380 → 383 |

All 88,832 account and asset checks on the previous captures reconcile. Of the 1,946 routes, 1,025 use at least one inferred venue layout. Nineteen transactions include inferred refunds. Agreement with the journal does not certify these inferences. Previously saved records retain their event IDs. Where an old origin spans multiple corrected movements, Stria may ask the investigator to select it again.

The independent capture starts at finalized slot 477100984 with four batches spaced 6,200 slots apart (SHA-256 `775e212f600fd7949fe364c768db13b4d6955c9b183b5f7290cfecf6ae1b33f0`). Six routes remain incomplete. Four use unrecognized BinaryFi V4 variants, one has two ZeroFi executions for one Jupiter step and one spends from a different account in a round trip. Another transaction has unresolved SOL returns. These seven cases were also unresolved in the previous decoder. No previously strict route was lost.

### Earlier balance audit

Of the previous 393, 75 had unexplained balance changes. Token-2022 withholding explains 36, Pump volume account closures and buyback fees explain 38, and one Jupiter YOLO rent refund is inferred from the matched account lifecycle, funding and signer credit. The inspector retains that warning. A further discrepancy outside those 75 belonged to a newly decoded Sanctum withdrawal. All balances reconcile when the inferred refund is included.

The optional final file freezes public mainnet mint schedules from finalized getMultipleAccounts (jsonParsed, observation slot per mint). Omitting it reproduces 36 unresolved cases. The decoder applies a known epoch rate with integer rounding and the mint cap only when every recorded balance for that mint agrees. Missing or conflicting historical rates leave discrepancies visible. The original RPC hash covers the transaction. The supplemental mint evidence travels separately in the snapshot.

The server requests [CoinGecko pool OHLCV](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) by exact Solana pool address and checks both mints. It requests up to 30 minutes either side of the swap and preserves missing intervals. The chart is live provider data and availability depends on indexing, retention and rate limits.

Without a key, the source is CoinGecko's public GeckoTerminal API. For CoinGecko API access set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN=pro` (including Analyst) or `demo` in the server environment and restart the API. Keep the displayed provider attribution and link when sharing charts.

Token identities use the same credentials and the Solana on-chain multi-token endpoint, in batches of up to 30 exact mints. Native SOL and wrapped SOL retain distinct tickers. Missing metadata falls back to the hourly cached CoinGecko Solana directory, then configured Solscan or Helius, the bundled token list and DEX Screener. Logos are optional raster images served through Stria from restricted provider CDNs. A listing or logo does not establish authenticity. Verify the mint. Display metadata never sets decimals, historical prices or attribution.

Click a token logo for its market card. The historical reference uses a completed USD minute candle or an earlier CoinGecko sample within two hours. The card gives the quote timestamp separately from the transfer time. The chart shows later observations dashed. For decoded swaps the execution marker uses actual input and output amounts, with separate route and stage views. Pair references divide matching UTC observations of the same type. A difference from an earlier reference is not a slippage measurement. Current liquidity counts only the requested token's reserves across indexed Solana pools. Native SOL uses WSOL reserves as a labeled proxy. Mint age requires an initialization instruction in the earliest indexed records. An observed history span is labeled separately.

For a decoded pool, Stria requests one-minute CoinGecko or GeckoTerminal candles by pool address and checks both mints. If no earlier close is available, indexed Solana history can reconstruct the last three completed minutes from the input vault. This fallback scans up to six pages of 100 successful transactions, rejects incomplete windows and orders trades by slot, transaction index and movement order. The latest trade may be inside the execution minute but must precede the selected transaction. Split-route comparisons weight output per unit of input by actual inputs before inversion, and require both totals to reconcile. Only common closed minutes are compared. The broader USD series remains separate.

For the hosted release, configure the repository Actions secret `COINGECKO_API_KEY`. Deployment updates the server environment, checks provider access and restores the previous configuration if the release fails. An empty secret leaves the server environment unchanged.

[Try a Raydium WSOL → USDC swap](https://stria.baqbaq.world/?tx=4PgXHFyKvtpNKBf3TqTnjQiAfusji2yZS7FXuwTJbd8WkkLoQm2vp2dQKT1Zf6iMJCXQsJ3ssg39gyiXNwsEAbkA). Start the investigation and choose **Check later transfers**. Each page extends the same map. A page can end inside the payment slot, so check the next page to verify that interval. LIFO, FIFO and Haircut estimate the share of this particular pool output in each subsequent payment. A router or intermediary can receive the pool output.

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

### Private usage dashboard

Open `/admin`. Set `STRIA_ADMIN_HASH` in the API environment to the lowercase SHA-256 hex digest of a randomly generated high-entropy password (at least 24 random bytes before encoding). Without it, login is disabled. Restart the API after rotation. Sessions expire after 12 hours or a restart. Never commit the password.

Sign in once in each owner browser to exclude its visitor cookie retroactively. Use a separate browser profile for manual QA and open `/?stria_test=1` before testing, or send `X-Stria-Test: 1` on activity requests. WebDriver and known crawler signatures are filtered automatically. The dashboard estimates active browsers, not identified people. Unrecognized automation can be excluded manually. Network status → Usage privacy disables analytics for the current browser. No wallet, signature, note text, raw errors or query strings belong in telemetry.

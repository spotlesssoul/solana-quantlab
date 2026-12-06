# Solana QuantLab — Survivorship-Aware DEX Backtesting & Risk Intelligence

**Long Tail Hackathon — Trading & Financial Markets track.**
*Test Strategies. Measure Risk. Trade Smarter.*

Solana QuantLab is a quantitative research tool that backtests trading
strategies on real Solana DEX pool history — **including pools that have
since died** — so results are not biased toward survivors. It runs a
moving-average crossover (and three other strategies) over CoinGecko
OHLCV data, applies fees and slippage to every trade, and reports risk
honestly, with the full trade log and the exact window used.

Built in Node.js (zero dependencies). CLI-first: the repo link is the
deliverable (no hosting). A local 6-page web dashboard is included as a
demo aid. **Real data only — no mock/demo numbers anywhere.** Every
number on screen comes from a computation over real OHLCV or from the
snapshot dataset; where data is insufficient the UI says so instead of
inventing a number.

> Built from 1 December 2026 for the Long Tail hackathon (build window
> 1–15 Dec 2026). Everything in this repository is new work for this
> entry.

## Quick start

```sh
npm install          # no dependencies (pure Node >= 20)
npm test             # 27 unit + known-answer + validation tests
npm run backtest -- --list-universe
npm run backtest -- --strategy ma --pool Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw
npm start            # dashboard at http://127.0.0.1:3000
```

The backtester runs **keyless** out of the box (GeckoTerminal). To use
the free CoinGecko Analyst key (higher rate limits, 5 months of data):

```sh
cp .env.example .env   # then put your key in COINGECKO_API_KEY
```

The key is optional — without it the app falls back to keyless
GeckoTerminal automatically. **Never commit `.env`** (mode 600,
gitignored; `.env.example` ships empty).

## Usage (CLI)

```sh
npm run backtest -- --list-universe
npm run backtest -- --fetch-ohlcv <pool_address> [--timeframe day|hour|minute] [--refresh]
npm run backtest -- --strategy <name> --pool <address> [--timeframe hour] [--capital 10000]
                   [--fee 0.003] [--slippage 0.0005] [--fast 20] [--slow 50]
                   [--lookback 12] [--mean-rev-ma 20]
```

Strategies: `buy-hold`, `ma`, `momentum`, `mean-reversion` (default:
`ma`). Default pool: Fartcoin / SOL (longest history, 4,996 hourly
candles). A pool with fewer candles than its strategy needs is excluded
with a clear message — it is never run on insufficient data.

## What it does — an honest example

Moving Average Crossover (Fast 20 / Slow 50, hourly) on Fartcoin / SOL,
4,996 hourly candles (2026-05-11 → 2026-12-06, 208.3 days):

| Metric | Value |
|---|---|
| Net PnL | **−$3,935.99 (−39.36%)** |
| Gross PnL | −$1,086.31 |
| Win Rate | 31.37% (16 / 51 trades) |
| Profit Factor | 0.59 |
| Max Drawdown | 49.01% ($5,467.53) |
| Sharpe Ratio | −0.70 |
| Fees Paid | $2,443.11 · Slippage Cost $406.57 |
| Final Equity | $6,064.01 (from $10,000) |

Buy & Hold on the same pool/window: **−77.99%**. Momentum: −87.56%
(159 trades). Mean Reversion: −44.33% (36 trades). These are real,
losing backtests on a falling memecoin — the MA strategy beats Buy &
Hold here but still loses to fees and whipsaw. QuantLab reports losses
as readily as wins; a backtester that only ever shows profits is not
measuring anything.

## How CoinGecko API is used

All market data comes from CoinGecko. OHLCV (price history) is the
core input — every backtest result is computed from it.

- **CoinGecko Pro API** (`pro-api.coingecko.com`, Analyst plan, free
  hackathon claim) is the first OHLCV source when `COINGECKO_API_KEY`
  is configured. Header `x-cg-pro-api-key`. Higher rate limit
  (100/min self-cap), 5 months of historical data.
- **GeckoTerminal** (`api.geckoterminal.com`, keyless) is the fallback
  on any Pro error — and the only source when no key is configured.
  The cache format is identical either way, and the source is recorded
  in the cache metadata.
- **Endpoint:** `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/{timeframe}`
  (Pro) / the equivalent GeckoTerminal endpoint (keyless). Timeframes:
  day / hour / minute. Max `limit` 1000 per request.
- **Fetching:** per pool, paged backwards via `before_timestamp`
  (max 10 pages), de-duplicated by timestamp, sorted oldest-first
  (the endpoint returns newest-first), cached to `data/ohlcv/` so
  repeated backtests do not re-fetch. Upstream calls are rate-limited
  (GeckoTerminal self-cap 20/min, Pro 100/min) with retries on 429.
- **Verified live (6 Dec 2026):** Pro ping OK; Pro candles match the
  cached GeckoTerminal candles exactly on all complete hours (the
  current, still-forming hour candle differs, as expected).
- **History boundary (verified):** `before_timestamp` older than
  ~6 months is rejected (HTTP 401). That is the retrievable-history
  boundary, not an error — the cache treats it as a boundary and keeps
  the reachable candles. Practical reach: daily ~1 year, hourly
  ~209 days.

Data attribution: market data by **CoinGecko** — the dashboard footer
reads "Powered by CoinGecko & Solana", and CoinGecko is credited
wherever its data is shown.

## How Solana is used

Solana integration is the on-chain data itself: every pool in the
universe is a real Solana DEX pool (Pump.fun, PumpSwap, Meteora,
Raydium, …), identified by its on-chain pool address, with its DEX,
pair, creation date, status, and price history. The backtester runs on
that on-chain history; no wallet, signing, transfer, swap, or mainnet
transaction is involved — this is historical simulation and paper
trading only.

## Pool universe — survivorship-aware by construction

- Source: dated snapshots (`data/snapshots/`, a one-time copy taken at
  build start; this project owns its copy and never reads the Analytics
  project at runtime). Current copy: **2026-12-05 + 2026-12-06 —
  1,530 pools, 1,530 active, 0 inactive.**
- A pool is **active** if it appears in the latest snapshot,
  **inactive** if it was seen before but is absent (died, migrated,
  delisted). Inactive pools are **kept** in the universe and in
  historical evaluation — dropping them would bias every result toward
  survivors. With only 1 day between the two snapshots, inactive is
  still 0; it grows as snapshots accumulate (re-copy the snapshots
  before submission for the freshest universe).
- By DEX: Pump.fun 1,261 · PumpSwap 116 · Meteora DAMM V2 53 ·
  Meteora DBC 50 · Raydium Launchlab 15 · StonkFun 10 · Raydium 8 ·
  FluxBeam 6. Pool creation range 2024-10-18 → 2026-12-06; 18 pools
  pre-date Dec 2026 (oldest Fartcoin / SOL, Oct 2024) and are the only
  ones with enough daily history for MA 20/50 on daily candles.

## Backtesting methodology

- **Strategies** (`lib/strategies.mjs`): Buy & Hold (baseline);
  Moving Average Crossover (Fast 20 / Slow 50, configurable); Momentum
  (lookback 12 candles, entry when the 12-candle return exceeds +2%,
  exit when it turns negative); Mean Reversion (MA 20, entry when price
  is 5% below its 20-candle average, exit at or above the average).
  All long-only, all-in (100% of equity), one position at a time, no
  leverage, no shorting.
- **Execution:** a signal computed at the close of candle *t* executes
  at the **open of candle *t+1*** — never at the close of *t*. Any open
  position is closed at the close of the last candle (forced exit).
  This removes look-ahead bias by construction (verified by a
  truncation test: signals at *t ≤ 5* are identical on candles 0..5
  vs 0..9).
- **Fees & slippage:** fee 0.3% per side + slippage 0.05% on the
  execution price, applied to **every** trade, no exceptions
  (configurable 0–5% fee, 0–2% slippage). Net PnL = Gross PnL − Fees
  − Slippage; both are shown next to every result and in the trade log.
- **Metrics** (`lib/metrics.mjs`): Net/Gross PnL, Win Rate, Profit
  Factor, Max Drawdown (peak-to-trough on the net equity curve), Sharpe
  Ratio, Sortino Ratio, Volatility, Average Trade Return, Total Trades,
  Exposure %, Time in Position, Fees Paid, Slippage Cost. Annualisation:
  hourly √8760, daily √365, minute √525600. Insufficient data → `"n/a"`,
  never NaN, never a crash, never a fabricated number.
- **Determinism:** same inputs → same outputs, bit-for-bit (tested).
  No randomness, no wall-clock dependence in the engine.

## Correctness — the decisive criterion

`npm test` — **27 tests, all passing**, including the three
known-answer checks (QUANT-SPEC.md §4):

- (a) Buy & Hold 100 → 110 = **+9.2317% exact** (matches the closed
  form to <1e-9).
- (b) A no-trade run returns **0 PnL, 0 trades, flat equity**, and
  per-trade metrics `"n/a"`.
- (c) A single-trade hand calculation (MA Fast 2 / Slow 3, synthetic
  10-candle series): Net **+$308.45**, +3.08%, 1 trade, Win Rate 100%,
  Profit Factor ∞, Fees $61.02, Slippage $10.15, Gross $379.62,
  Exposure 50%.
- Plus: no-look-ahead truncation test, bit-for-bit determinism test,
  and pool-address validation tests (a `../` address is rejected at
  the server, CLI, and cache layer).

## Web dashboard

`npm start` → http://127.0.0.1:3000 (binds 127.0.0.1 by default;
`HOST`/`PORT` from `process.env` take precedence over `.env`).
Six pages (hash router, Chart.js 4.6.2 vendored in `public/vendor/` —
no CDN): **Overview, Strategy Builder, Backtest Results, Risk
Analysis, Pool Universe, Methodology & Data**. Dark navy + purple /
blue / cyan, matching the design reference (the numbers in the mockup
are DEMO placeholders — the UI shows real data only, with an honest
empty state until a real backtest exists).

API: `GET /api/health`, `GET /api/universe`,
`GET /api/universe/pools`, `GET /api/pools/:address`,
`POST /api/backtest`, `POST /api/compare`, `GET /api/runs`. Backtest
runs are logged to `data/runs.json` (max 50, newest first; runtime
state, gitignored) and power the Overview's recent activity. The
Overview auto-runs the 4-strategy comparison once on the default pool
(Fartcoin / SOL, cached OHLCV — no API cost) so the page shows real
data, not a blank.

## Screenshots

Six screenshots, one per page, taken from the live server with real
data (`app/screenshots/`):

1. `shot-1-overview.png` — Overview (4-strategy comparison, equity curves)
2. `shot-2-builder.png` — Strategy Builder (Fartcoin / SOL config)
3. `shot-3-results.png` — Backtest Results (MA 20/50 KPI cards + equity curve)
4. `shot-4-risk.png` — Risk Analysis (Max DD donut + risk metrics)
5. `shot-5-universe.png` — Pool Universe (1,530 pools)
6. `shot-6-methodology.png` — Methodology & Data

## Architecture

- `lib/config.mjs` — paths, GeckoTerminal base, Pro API base, self-caps.
- `lib/validate.mjs` — pool-address validation (Solana base58, 32–44 chars).
- `lib/ratelimit.mjs` — token-bucket limiter.
- `lib/geckoterminal.mjs` — keyless `getOhlcv()` (day/hour/minute).
- `lib/coingecko.mjs` — Pro API client (`x-cg-pro-api-key`).
- `lib/universe.mjs` — universe builder (incl. dead pools).
- `lib/ohlcv-cache.mjs` — OHLCV fetch + disk cache, source selection.
- `lib/strategies.mjs` — the 4 strategies + parameter validation.
- `lib/backtest.mjs` — backtest engine (fees, slippage, trade log).
- `lib/metrics.mjs` — risk / performance metrics.
- `cli/backtest.mjs` — CLI (`--list-universe`, `--fetch-ohlcv`, `--strategy`).
- `server.mjs` — dashboard server + API (Node built-ins only).
- `public/` — 6-page dashboard (hash router, vendored Chart.js).
- `data/snapshots/` — copied snapshot files (the dataset, committed).
- `data/ohlcv/` — OHLCV cache (generated, gitignored).
- `data/universe.json` — built universe (derived, regenerable).
- `data/runs.json` — recent backtest runs (runtime state, gitignored).

## Limitations and assumptions (read before judging)

- **Short history is the honest constraint.** The backtest window is
  per-pool, from pool creation to present. Pools launched in Dec 2026
  have **days** of history, not months — so MA 20/50 cannot run on
  daily candles for them yet. The default timeframe is **hourly**
  (50 hourly candles ≈ 2 days). The per-pool window (first/last
  candle, candle count, day count) is stated on every result.
- **Annualised ratios on a short window are statistically weak.**
  Sharpe/Sortino are mathematically defined on a 208-day hourly
  window but the window is short; the window length is always shown
  next to them (see Methodology).
- **OHLCV is price + volume only.** It carries **no reserve /
  liquidity** data. Liquidity risk is therefore assessed from volume
  data, not from reserves — the UI and Methodology say this explicitly.
- **Inactive pools: 0 so far.** The universe is survivorship-aware by
  design, but with snapshots only 1 day apart no pool has died yet in
  the observed window. Inactive pools appear as snapshots accumulate.
- **The universe is a one-time copy** (2026-12-05 + 2026-12-06).
  Re-copy the snapshots before submission for the freshest universe;
  the runtime never reads the Analytics project.
- **Results are historical simulation, not live trading.** Fees and
  slippage are modelled, not measured from on-chain execution. Past
  backtest performance does not predict future returns — and, as the
  example above shows, the strategies lose money on this window.

## Security

- The CoinGecko Analyst key lives **only** in `app/.env` (mode 600,
  gitignored). `.env.example` ships empty. The key is never hardcoded,
  logged, committed, or sent to the browser — `/api/health` reports
  only the boolean `keyConfigured`.
- Pool addresses are validated as Solana base58 (32–44 chars) at the
  server input boundary (`parseBacktestInput`), the CLI (`--pool`,
  `--fetch-ohlcv`), and the cache layer (`cachePath`) — a `../`
  address is rejected with a clear error at all three.
- Zero npm dependencies. All data files are public market data only;
  no personal data, no owner email or username in repo files.
- Do NOT submit without the Owner's explicit approval for that
  submission.

## Constraints

- Free-only. No paid service, API, subscription, or license.
- Real data only. No mock/demo numbers presented as real.
- This project is separate from the Analytics entry (Long Tail track
  1): separate repo, separate code, separate data copy. The Analytics
  project is untouched (no changes to its repo, code, dashboard,
  snapshot cron, or 12 Dec survival evaluation).

---

*Solana QuantLab — Test Strategies. Measure Risk. Trade Smarter.*
*Market data by [CoinGecko](https://www.coingecko.com/). Built on Solana.*

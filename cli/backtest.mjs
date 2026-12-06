#!/usr/bin/env node
// Solana QuantLab CLI — Phase 1 (data layer) + Phase 2 (backtest engine).
//   npm run backtest -- --list-universe
//       Print the pool universe (total / active / inactive) and save
//       data/universe.json.
//   npm run backtest -- --fetch-ohlcv <pool_address> [--timeframe day|hour|minute] [--refresh]
//       Fetch a pool's OHLCV history (keyless GeckoTerminal, or the
//       CoinGecko Pro API when COINGECKO_API_KEY is configured) and cache
//       it to data/ohlcv/<address>-<timeframe>.json.
//   npm run backtest -- --strategy <name> --pool <address>
//       Run a strategy end-to-end over a pool's cached OHLCV and print the
//       KPI cards + trade log. Strategies: buy-hold, ma, momentum,
//       mean-reversion. Defaults: --strategy ma --pool <Fartcoin/SOL>.
//       Options: --timeframe hour|day|minute, --capital N, --fee F,
//       --slippage S, --fast F, --slow S, --lookback N, --mean-rev-ma L.
import { buildAndSaveUniverse, loadUniverse } from '../lib/universe.mjs';
import { getOhlcvCached, loadCachedOhlcv } from '../lib/ohlcv-cache.mjs';
import { runBacktest } from '../lib/backtest.mjs';
import { computeMetrics } from '../lib/metrics.mjs';
import { STRATEGY_META } from '../lib/strategies.mjs';
import { assertValidPoolAddress } from '../lib/validate.mjs';

const FARTCOIN_POOL = 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw'; // Fartcoin / SOL, longest history (4,996 hourly candles)

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

function usage() {
  console.log(`Solana QuantLab — Survivorship-Aware DEX Backtesting

Usage:
  npm run backtest -- --list-universe
      Print the pool universe (total / active / inactive) and save data/universe.json.
  npm run backtest -- --fetch-ohlcv <pool_address> [--timeframe day|hour|minute] [--refresh]
      Fetch a pool's OHLCV history and cache it to data/ohlcv/.
  npm run backtest -- --strategy <name> --pool <address>
      Run a strategy end-to-end and print KPI cards + trade log.
      Strategies: buy-hold, ma, momentum, mean-reversion (default: ma).
      Default pool: Fartcoin / SOL (longest history, 4,996 hourly candles).
      Options: --timeframe hour|day|minute (default hour), --capital N (default 10000),
      --fee F (default 0.003), --slippage S (default 0.0005), --fast F (default 20),
      --slow S (default 50), --lookback N (default 12), --mean-rev-ma L (default 20).
  npm run backtest -- --help
      Show this help.

Fees (0.3%/side) + slippage (0.05%) apply to every trade. A pool with fewer
candles than its strategy needs is excluded with a clear message (§5).`);
}

function fmtTs(ts) {
  return ts ? new Date(ts * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z') : 'n/a';
}

async function listUniverse() {
  const { universe, outPath } = buildAndSaveUniverse();
  console.log(`Pool universe (from ${universe.snapshot_dates.length} snapshot(s): ${universe.snapshot_dates.join(', ')})`);
  console.log(`  Total pools:    ${universe.total}`);
  console.log(`  Active:         ${universe.active} (present in latest snapshot ${universe.latest_date})`);
  console.log(`  Inactive:       ${universe.inactive} (seen before, absent from latest — kept, not dropped)`);
  // DEX breakdown (top 8).
  const byDex = new Map();
  for (const p of universe.pools) {
    const k = p.dex_name || p.dex_id || 'unknown';
    byDex.set(k, (byDex.get(k) || 0) + 1);
  }
  console.log('  By DEX (top 8):');
  for (const [dex, n] of [...byDex.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    console.log(`    ${dex}: ${n}`);
  }
  const created = universe.pools.map((p) => p.pool_created_at).filter(Boolean).sort();
  if (created.length) {
    console.log(`  Pool creation range: ${created[0]} .. ${created[created.length - 1]}`);
  }
  console.log(`  Saved to ${outPath}`);
}

async function fetchOhlcv() {
  const address = valueOf('--fetch-ohlcv');
  if (!address) {
    console.error('error: --fetch-ohlcv requires a pool address');
    process.exit(1);
  }
  try { assertValidPoolAddress(address); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
  const timeframe = valueOf('--timeframe') || 'hour';
  if (!['day', 'hour', 'minute'].includes(timeframe)) {
    console.error('error: --timeframe must be day, hour, or minute');
    process.exit(1);
  }
  const result = await getOhlcvCached(address, timeframe, { refresh: flag('--refresh') });
  console.log(`OHLCV ${timeframe} for ${address}`);
  console.log(`  Source: ${result.fromCache ? 'disk cache' : 'fetched from GeckoTerminal (keyless)'}`);
  console.log(`  Candles: ${result.candles}`);
  console.log(`  Range: ${fmtTs(result.first_timestamp)} .. ${fmtTs(result.last_timestamp)}`);
  if (result.fetch_error) console.log(`  Fetch stopped early: ${result.fetch_error}`);
  if (result.history_boundary) console.log(`  Note: ${result.history_boundary}`);
  if (result.pages_fetched) console.log(`  Pages fetched: ${result.pages_fetched}`);
  console.log(`  Cached at data/ohlcv/${address}-${timeframe}.json`);
}

function fmtMoney(v) {
  if (v === 'n/a') return 'n/a';
  if (typeof v === 'number') return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return String(v);
}

function fmtPct(v, digits = 2) {
  if (v === 'n/a') return 'n/a';
  return `${(v * 100).toFixed(digits)}%`;
}

function fmtRatio(v) {
  if (v === 'n/a') return 'n/a';
  if (v === Infinity) return '∞';
  return v.toFixed(2);
}

async function runBacktestCmd() {
  const strategy = valueOf('--strategy') || 'ma';
  if (!STRATEGY_META[strategy]) {
    console.error(`error: unknown strategy '${strategy}' (buy-hold, ma, momentum, mean-reversion)`);
    process.exit(1);
  }
  const poolAddress = valueOf('--pool') || FARTCOIN_POOL;
  try { assertValidPoolAddress(poolAddress); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
  const timeframe = valueOf('--timeframe') || 'hour';
  if (!['day', 'hour', 'minute'].includes(timeframe)) {
    console.error('error: --timeframe must be day, hour, or minute');
    process.exit(1);
  }
  const capital = Number(valueOf('--capital') || 10000);
  const fee = Number(valueOf('--fee') || 0.003);
  const slippage = Number(valueOf('--slippage') || 0.0005);
  const params = {
    fast: Number(valueOf('--fast') || 20),
    slow: Number(valueOf('--slow') || 50),
    lookback: Number(valueOf('--lookback') || 12),
    meanRevMa: Number(valueOf('--mean-rev-ma') || 20),
  };

  // Pool identity (from the universe; unknown pools still run, without a name).
  const universe = loadUniverse();
  const pool = universe.pools.find((p) => p.address === poolAddress);
  const poolLabel = pool ? `${pool.pool_name || pool.name || poolAddress} (${pool.dex_name || pool.dex_id || '?'})` : poolAddress;

  // OHLCV: cached if present, else fetched (Pro API when the key is set,
  // keyless GeckoTerminal otherwise — see lib/ohlcv-cache.mjs).
  let cached = loadCachedOhlcv(poolAddress, timeframe);
  let sourceNote = '';
  if (!cached) {
    console.log(`No cached ${timeframe} OHLCV for ${poolAddress} — fetching…`);
    const fetched = await getOhlcvCached(poolAddress, timeframe, { poolCreatedAt: pool?.pool_created_at || null });
    cached = fetched;
    sourceNote = fetched.fromCache ? ' (disk cache)' : ` (fetched, source: ${fetched.ohlcv_source || 'geckoterminal'})`;
    if (fetched.fetch_error) console.log(`  Fetch stopped early: ${fetched.fetch_error}`);
    if (fetched.history_boundary) console.log(`  Note: ${fetched.history_boundary}`);
  } else {
    sourceNote = ` (disk cache, source: ${cached.ohlcv_source || 'geckoterminal'})`;
  }
  const candles = cached.ohlcv || [];
  if (candles.length === 0) {
    console.log(`No ${timeframe} OHLCV available for ${poolAddress} — nothing to backtest.`);
    return;
  }

  // Warm-up exclusion (§5): a pool with fewer candles than its strategy
  // needs is excluded from that strategy's run, with a clear message.
  const minCandles = STRATEGY_META[strategy].minCandles(params);
  if (candles.length < minCandles) {
    console.log(`Pool excluded for ${STRATEGY_META[strategy].name}: ${candles.length} ${timeframe} candles, needs ${minCandles} (warm-up).`);
    console.log(`  Pool: ${poolLabel}`);
    console.log(`  Window: ${fmtTs(cached.first_timestamp)} .. ${fmtTs(cached.last_timestamp)}`);
    return;
  }

  const result = runBacktest({ candles, strategy, params, initialCapital: capital, fee, slippage });
  const m = computeMetrics(result, timeframe);
  const windowDays = ((result.lastTimestamp - result.firstTimestamp) / 86400).toFixed(1);

  console.log(`Solana QuantLab — Backtest${sourceNote}`);
  console.log(`  Strategy: ${STRATEGY_META[strategy].name}${strategy === 'ma' ? ` (Fast ${params.fast} / Slow ${params.slow})` : strategy === 'momentum' ? ` (lookback ${params.lookback})` : strategy === 'mean-reversion' ? ` (MA ${params.meanRevMa})` : ''}`);
  console.log(`  Pool: ${poolLabel}${pool ? ` — ${pool.status}` : ''}`);
  console.log(`  Window: ${fmtTs(result.firstTimestamp)} .. ${fmtTs(result.lastTimestamp)} (${result.candles} ${timeframe} candles, ${windowDays} days)`);
  console.log(`  Fee: ${(fee * 100).toFixed(2)}%/side | Slippage: ${(slippage * 100).toFixed(3)}% | Initial capital: ${fmtMoney(capital)}`);
  console.log(`  Net PnL: ${fmtMoney(m.netPnl)} (${fmtPct(m.netReturn)}) | Gross PnL: ${fmtMoney(m.grossPnl)}`);
  console.log(`  Win Rate: ${fmtPct(m.winRate)} (${m.totalTrades ? `${result.trades.filter((t) => t.netPnl > 0).length} / ${m.totalTrades}` : '0 / 0'}) | Profit Factor: ${fmtRatio(m.profitFactor)}`);
  console.log(`  Max Drawdown: ${fmtPct(m.maxDrawdown.pct)} (${fmtMoney(m.maxDrawdown.usd)})`);
  console.log(`  Sharpe: ${fmtRatio(m.sharpe)} | Sortino: ${fmtRatio(m.sortino)} | Volatility: ${fmtPct(m.volatility)}`);
  console.log(`  Total Trades: ${m.totalTrades} | Avg Trade: ${m.avgTradeReturn === 'n/a' ? 'n/a' : `${fmtMoney(m.avgTradeReturn.usd)} (${fmtPct(m.avgTradeReturn.pct)})`}`);
  console.log(`  Exposure: ${fmtPct(m.exposurePct / 100)} (${m.timeInPosition} of ${m.candles} candles in position)`);
  console.log(`  Fees Paid: ${fmtMoney(m.feesPaid)} | Slippage Cost: ${fmtMoney(m.slippageCost)}`);
  console.log(`  Final Equity: ${fmtMoney(result.finalEquity)}`);
  if (result.trades.length === 0) {
    console.log('  Trade log: (no trades — strategy generated no signals in this window)');
    return;
  }
  console.log(`  Trade log (${result.trades.length} trade${result.trades.length === 1 ? '' : 's'}):`);
  const show = result.trades.length <= 100 ? result.trades : [...result.trades.slice(0, 50), null, ...result.trades.slice(-10)];
  for (const t of show) {
    if (!t) { console.log('    …'); continue; }
    console.log(`    #${result.trades.indexOf(t) + 1} ${t.forced ? 'FORCED-EXIT' : ''} in ${fmtTs(t.entryTimestamp)} @ ${fmtMoney(t.entryPrice)} -> out ${fmtTs(t.exitTimestamp)} @ ${fmtMoney(t.exitPrice)} | units ${t.units.toFixed(4)} | net ${fmtMoney(t.netPnl)} (${fmtPct(t.returnPct)}) | fees ${fmtMoney(t.feesPaid)} slip ${fmtMoney(t.slippageCost)} | hold ${t.holdingCandles} candles`);
  }
}

if (flag('--help') || flag('-h')) {
  usage();
} else if (flag('--list-universe')) {
  await listUniverse();
} else if (valueOf('--fetch-ohlcv')) {
  await fetchOhlcv();
} else if (valueOf('--strategy') || flag('--run')) {
  await runBacktestCmd();
} else {
  usage();
  console.log('\nTip: npm run backtest -- --strategy ma --pool <address> runs a backtest.');
}

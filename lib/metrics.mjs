// Risk / performance metrics (QUANT-SPEC.md §2).
// All ratios use net equity (after fees and slippage). Risk-free rate rf = 0.
// A metric that cannot be computed from the data is the string 'n/a' —
// never NaN, never a crash, never a fabricated number (see §2 table and
// §4(b) for each metric's undefined case).
//
// Annualisation: N = periods/year — hourly 8760 (sqrt 93.59),
// daily 365 (19.10), minute 525600 (724.98). The window length (days,
// candle count) must always be displayed next to an annualised ratio —
// a Sharpe annualised from a few days of hourly data is mathematically
// defined but statistically weak.

export const PERIODS_PER_YEAR = { hour: 8760, day: 365, minute: 525600 };

export function periodsPerYear(timeframe) {
  return PERIODS_PER_YEAR[timeframe] || null;
}

/** Per-candle returns r_i = E_i / E_{i-1} - 1 for i = 1..M-1. */
export function equityReturns(equityCurve) {
  const r = [];
  for (let i = 1; i < equityCurve.length; i++) {
    r.push(equityCurve[i] / equityCurve[i - 1] - 1);
  }
  return r;
}

function mean(xs) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Sample standard deviation (N-1 denominator). Returns null when n < 2. */
function sampleStd(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  const v = xs.reduce((a, x) => a + (x - m) * (x - m), 0) / (xs.length - 1);
  return Math.sqrt(v);
}

/**
 * Compute all metrics for a backtest result (as returned by
 * lib/backtest.mjs runBacktest). `timeframe` selects the annualisation.
 */
export function computeMetrics(result, timeframe = 'hour') {
  const { equityCurve, trades, initialCapital } = result;
  const M = equityCurve.length;
  const N = periodsPerYear(timeframe);
  const sqrtN = N ? Math.sqrt(N) : null;

  const finalEquity = equityCurve[M - 1];
  const netPnl = finalEquity - initialCapital;
  const netReturn = netPnl / initialCapital;
  const grossPnl = trades.reduce((a, t) => a + t.grossPnl, 0);
  const feesPaid = trades.reduce((a, t) => a + t.feesPaid, 0);
  const slippageCost = trades.reduce((a, t) => a + t.slippageCost, 0);

  // Win rate / profit factor.
  const totalTrades = trades.length;
  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl < 0);
  const winRate = totalTrades === 0 ? 'n/a' : wins.length / totalTrades;
  const grossProfit = wins.reduce((a, t) => a + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.netPnl, 0));
  let profitFactor;
  if (totalTrades === 0) profitFactor = 'n/a';
  else if (grossLoss === 0) profitFactor = grossProfit > 0 ? Infinity : 'n/a';
  else profitFactor = grossProfit / grossLoss;

  // Max drawdown (peak-to-trough, on the equity curve).
  let peak = equityCurve[0];
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (const e of equityCurve) {
    if (e > peak) peak = e;
    const ddUsd = peak - e;
    const ddPct = peak > 0 ? ddUsd / peak : 0;
    if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  // Return-based ratios.
  const returns = equityReturns(equityCurve);
  const std = sampleStd(returns);
  const meanR = returns.length ? mean(returns) : null;
  const sharpe = (std === null || std === 0 || sqrtN === null) ? 'n/a' : (meanR / std) * sqrtN;
  const downsideDev = returns.length
    ? Math.sqrt(returns.reduce((a, r) => a + Math.min(r, 0) ** 2, 0) / returns.length)
    : 0;
  const sortino = (downsideDev === 0 || sqrtN === null) ? 'n/a' : (meanR / downsideDev) * sqrtN;
  const volatility = (std === null || std === 0 || sqrtN === null) ? 'n/a' : std * sqrtN;

  // Trade averages / exposure.
  const avgTradeReturn = totalTrades === 0
    ? 'n/a'
    : {
        usd: netPnl / totalTrades,
        pct: mean(trades.map((t) => t.returnPct)),
      };
  const timeInPosition = trades.reduce((a, t) => a + t.holdingCandles, 0);
  const exposurePct = M === 0 ? 'n/a' : (timeInPosition / M) * 100;

  return {
    netPnl,
    netReturn,
    grossPnl,
    winRate,
    profitFactor,
    maxDrawdown: { pct: maxDdPct, usd: maxDdUsd },
    sharpe,
    sortino,
    volatility,
    avgTradeReturn,
    totalTrades,
    exposurePct,
    timeInPosition,
    feesPaid,
    slippageCost,
    candles: M,
    windowDays: M > 0 ? (result.lastTimestamp - result.firstTimestamp) / 86400 : 0,
    annualisationPeriods: N,
  };
}

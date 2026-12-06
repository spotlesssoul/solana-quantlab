// Backtest engine tests — the THREE known-answer checks (QUANT-SPEC.md §4)
// plus no-look-ahead (truncation) and determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest } from '../lib/backtest.mjs';
import { generateSignals } from '../lib/strategies.mjs';
import { computeMetrics } from '../lib/metrics.mjs';
import { makeCandles, approx } from './helpers.mjs';

// §4(c) synthetic series.
const CLOSES_C = [100, 102, 101, 103, 105, 104, 106, 108, 107, 109];
const OPENS_C = [100, 100, 102, 101, 103, 105, 104, 106, 108, 107];

test('check (a): Buy & Hold 100 -> 110 = +9.2317% exact (fees + slippage)', () => {
  const candles = makeCandles([100, 110], [100, 110]);
  const r = runBacktest({ candles, strategy: 'buy-hold', initialCapital: 10000, fee: 0.003, slippage: 0.0005 });
  const m = computeMetrics(r, 'hour');
  assert.equal(r.trades.length, 1);
  // Exact: (110/100) x (1-f)^2 x (1-s)/(1+s) - 1 = +9.2317%.
  approx(m.netReturn, 0.092317, 1e-6, 'buy-hold return');
  approx(m.netPnl, 923.17, 0.02, 'buy-hold net PnL');
  // Closed-form cross-check.
  const closed = (110 / 100) * (1 - 0.003) ** 2 * (1 - 0.0005) / (1 + 0.0005) - 1;
  approx(m.netReturn, closed, 1e-9, 'buy-hold vs closed form');
});

test('check (b): no-trade run returns 0 PnL, 0 trades, flat equity, metrics n/a', () => {
  const candles = makeCandles(Array(10).fill(100));
  const r = runBacktest({ candles, strategy: 'ma', params: { fast: 2, slow: 3 }, initialCapital: 10000 });
  const m = computeMetrics(r, 'hour');
  assert.equal(r.trades.length, 0);
  assert.equal(m.netPnl, 0);
  assert.ok(r.equityCurve.every((e) => e === 10000), 'equity curve must be flat at C0');
  assert.equal(m.winRate, 'n/a');
  assert.equal(m.profitFactor, 'n/a');
  assert.equal(m.avgTradeReturn, 'n/a');
  assert.equal(m.sharpe, 'n/a');
  assert.equal(m.sortino, 'n/a');
  assert.equal(m.volatility, 'n/a');
  assert.equal(m.exposurePct, 0);
});

test('check (c): single-trade hand calculation (MA F=2/S=3)', () => {
  const candles = makeCandles(CLOSES_C, OPENS_C);
  const r = runBacktest({
    candles, strategy: 'ma', params: { fast: 2, slow: 3 },
    initialCapital: 10000, fee: 0.003, slippage: 0.0005,
  });
  const m = computeMetrics(r, 'hour');
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.equal(t.entryIndex, 5); // buy at open[5] = 105
  assert.equal(t.entryPrice, 105);
  assert.equal(t.exitIndex, 9); // forced exit at close[9] = 109
  assert.equal(t.exitPrice, 109);
  assert.equal(t.forced, true);
  approx(m.netPnl, 308.45, 0.02, 'net PnL');
  approx(m.netReturn, 0.030845, 0.0002, 'return');
  approx(m.grossPnl, 379.62, 0.02, 'gross PnL');
  approx(m.feesPaid, 61.02, 0.02, 'fees paid');
  approx(m.slippageCost, 10.15, 0.02, 'slippage cost');
  assert.equal(m.winRate, 1);
  assert.equal(m.profitFactor, Infinity);
  assert.equal(m.totalTrades, 1);
  assert.equal(m.exposurePct, 50); // 5 of 10 candles in position
  assert.equal(t.holdingCandles, 5);
  // Net = Gross - Fees - Slippage.
  approx(m.grossPnl - m.feesPaid - m.slippageCost, m.netPnl, 0.02, 'net = gross - fees - slippage');
  // Final equity equals C0 + net PnL.
  approx(r.finalEquity, 10000 + m.netPnl, 0.01, 'final equity');
  // Closed-form cross-check.
  const closed = (1 - 0.003) ** 2 * (1 - 0.0005) / (1 + 0.0005) * (109 / 105) - 1;
  approx(m.netReturn, closed, 1e-6, 'single-trade vs closed form');
});

test('no look-ahead bias (truncation): trades at t<=5 are identical on candles 0..5 and 0..9', () => {
  const full = makeCandles(CLOSES_C, OPENS_C);
  const trunc = full.slice(0, 6);
  const sigFull = generateSignals('ma', full, { fast: 2, slow: 3 }).filter((s) => s.t <= 5);
  const sigTrunc = generateSignals('ma', trunc, { fast: 2, slow: 3 });
  assert.deepEqual(sigTrunc, sigFull);
  const rFull = runBacktest({ candles: full, strategy: 'ma', params: { fast: 2, slow: 3 } });
  const rTrunc = runBacktest({ candles: trunc, strategy: 'ma', params: { fast: 2, slow: 3 } });
  // The entry (time, price, units) must be identical in both runs.
  assert.equal(rTrunc.trades.length, 1);
  assert.equal(rTrunc.trades[0].entryIndex, rFull.trades[0].entryIndex);
  assert.equal(rTrunc.trades[0].entryPrice, rFull.trades[0].entryPrice);
  assert.equal(rTrunc.trades[0].units, rFull.trades[0].units);
});

test('determinism: same inputs give bit-for-bit identical outputs', () => {
  const candles = makeCandles(CLOSES_C, OPENS_C);
  const opts = { candles, strategy: 'ma', params: { fast: 2, slow: 3 }, initialCapital: 10000 };
  const a = runBacktest(opts);
  const b = runBacktest(opts);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(computeMetrics(a, 'hour')), JSON.stringify(computeMetrics(b, 'hour')));
});

test('a sell signal while flat is ignored; a buy while long is ignored', () => {
  // Prices fall first (momentum exit signal while flat), then rise.
  const closes = [110, 108, 106, 104, 102, 100, 102, 104, 106, 108, 110, 112, 114, 116, 118];
  const candles = makeCandles(closes);
  const r = runBacktest({ candles, strategy: 'momentum', params: { lookback: 3 }, initialCapital: 10000 });
  assert.ok(r.trades.length >= 1, 'expected at least one completed trade');
  assert.ok(r.trades.every((t) => t.exitIndex > t.entryIndex), 'every trade must exit after entry');
});

test('engine rejects unsorted candles and non-positive prices', () => {
  const bad = makeCandles([100, 101]);
  bad.reverse();
  assert.throws(() => runBacktest({ candles: bad, strategy: 'buy-hold' }), /sorted oldest-first/);
  const zero = makeCandles([100, 0]);
  assert.throws(() => runBacktest({ candles: zero, strategy: 'buy-hold' }), /non-positive price/);
});

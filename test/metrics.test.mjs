// Metrics unit tests (QUANT-SPEC.md §2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, equityReturns } from '../lib/metrics.mjs';
import { approx } from './helpers.mjs';

function fakeResult(equityCurve, trades, initialCapital = 10000) {
  return {
    equityCurve,
    trades,
    initialCapital,
    firstTimestamp: 1700000000,
    lastTimestamp: 1700000000 + (equityCurve.length - 1) * 3600,
  };
}

test('max drawdown: peak 11000 to trough 9900 = 10% / $1100', () => {
  const m = computeMetrics(fakeResult([10000, 11000, 9900, 10500], []));
  approx(m.maxDrawdown.pct, 0.1, 1e-12, 'max DD pct');
  approx(m.maxDrawdown.usd, 1100, 1e-9, 'max DD usd');
});

test('max drawdown is 0 on a monotonically rising curve', () => {
  const m = computeMetrics(fakeResult([10000, 10100, 10200], []));
  assert.equal(m.maxDrawdown.pct, 0);
  assert.equal(m.maxDrawdown.usd, 0);
});

test('Sharpe / Sortino / Volatility on known returns [1%, -0.5%, 2%] (hourly)', () => {
  // E: 10000 -> 10100 -> 10049.50 -> 10250.49
  const m = computeMetrics(fakeResult([10000, 10100, 10049.5, 10250.49], []), 'hour');
  // mean = 0.0083333, sample std = 0.0125832, sqrt(8760) = 93.5898
  approx(m.sharpe, 61.98, 0.05, 'sharpe');
  // downside dev = sqrt(mean(min(r,0)^2)) = sqrt(0.000025/3) = 0.0028868
  approx(m.sortino, 270.15, 0.1, 'sortino');
  approx(m.volatility, 1.1777, 0.001, 'volatility');
});

test('Sortino is n/a when there are no downside observations', () => {
  const m = computeMetrics(fakeResult([10000, 10100, 10200, 10300], []), 'hour');
  assert.equal(m.sortino, 'n/a');
});

test('Sharpe is n/a with fewer than 2 returns', () => {
  const m = computeMetrics(fakeResult([10000, 10100], []), 'hour');
  assert.equal(m.sharpe, 'n/a');
  assert.equal(m.sortino, 'n/a');
  assert.equal(m.volatility, 'n/a');
});

test('win rate / profit factor from a trade list', () => {
  const trades = [
    { netPnl: 100, grossPnl: 120, feesPaid: 15, slippageCost: 5, holdingCandles: 3, returnPct: 0.01 },
    { netPnl: -50, grossPnl: -40, feesPaid: 8, slippageCost: 2, holdingCandles: 2, returnPct: -0.005 },
    { netPnl: 200, grossPnl: 220, feesPaid: 15, slippageCost: 5, holdingCandles: 5, returnPct: 0.02 },
  ];
  const m = computeMetrics(fakeResult([10000, 10250], trades), 'hour');
  approx(m.winRate, 2 / 3, 1e-12, 'win rate');
  approx(m.profitFactor, 300 / 50, 1e-12, 'profit factor');
  assert.equal(m.totalTrades, 3);
  assert.equal(m.feesPaid, 38);
  assert.equal(m.slippageCost, 12);
  assert.equal(m.timeInPosition, 10);
  assert.equal(m.exposurePct, 500); // 10 holding candles / 2 curve candles (synthetic input)
});

test('profit factor is Infinity when there are no losing trades', () => {
  const trades = [{ netPnl: 100, grossPnl: 110, feesPaid: 8, slippageCost: 2, holdingCandles: 2, returnPct: 0.01 }];
  const m = computeMetrics(fakeResult([10000, 10100], trades), 'hour');
  assert.equal(m.profitFactor, Infinity);
});

test('equityReturns: r_i = E_i / E_{i-1} - 1', () => {
  const r = equityReturns([100, 110, 99]);
  approx(r[0], 0.1, 1e-12, 'r1');
  approx(r[1], -0.1, 1e-12, 'r2');
  assert.deepEqual(equityReturns([100]), []);
});

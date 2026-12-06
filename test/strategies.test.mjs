// Strategy unit tests (QUANT-SPEC.md §1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { smaSeries, generateSignals, validateParams } from '../lib/strategies.mjs';
import { makeCandles } from './helpers.mjs';

test('smaSeries: null until the window is full, then the rolling mean', () => {
  assert.deepEqual(smaSeries([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(smaSeries([10, 10, 10], 3), [null, null, 10]);
  assert.deepEqual(smaSeries([1, 2], 3), [null, null]);
});

test('MA crossover: §4(c) synthetic series signals ENTRY at t=4 (and a second cross at t=7)', () => {
  const closes = [100, 102, 101, 103, 105, 104, 106, 108, 107, 109];
  const candles = makeCandles(closes);
  const signals = generateSignals('ma', candles, { fast: 2, slow: 3 });
  // t=4: SMA2 102->104 crosses above SMA3 102->103. t=7: SMA2 was EQUAL to
  // SMA3 at t=6 (105 = 105) and moves above at t=7 — the stated rule
  // (F(t-1) <= S(t-1) AND F(t) > S(t)) fires a second buy. The engine
  // ignores it (already long, one position), so check (c) still yields
  // exactly one trade — see backtest.test.mjs.
  assert.deepEqual(signals, [{ t: 4, action: 'buy' }, { t: 7, action: 'buy' }]);
});

test('MA crossover: flat prices generate no signals (no look-ahead, no noise trades)', () => {
  const candles = makeCandles(Array(10).fill(100));
  assert.deepEqual(generateSignals('ma', candles, { fast: 2, slow: 3 }), []);
});

test('MA crossover: a down-cross generates a sell', () => {
  // Flat, then rise (SMA2 crosses above SMA3), then fall (crosses back below).
  const closes = [100, 100, 100, 102, 104, 106, 108, 106, 104, 102, 100, 98];
  const candles = makeCandles(closes);
  const signals = generateSignals('ma', candles, { fast: 2, slow: 3 });
  assert.equal(signals[0].action, 'buy');
  assert.equal(signals[0].t, 3);
  assert.ok(signals.some((s) => s.action === 'sell'), `expected a sell signal, got ${JSON.stringify(signals)}`);
});

test('Momentum: buy when the 12-candle return exceeds +2%', () => {
  const closes = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113];
  const candles = makeCandles(closes);
  const signals = generateSignals('momentum', candles, { lookback: 12 });
  assert.equal(signals[0].t, 12);
  assert.equal(signals[0].action, 'buy');
});

test('Momentum: exit when the return turns negative', () => {
  const closes = [100, 102, 104, 106, 108, 110, 112, 114, 116, 118, 120, 122, 124, 110, 100, 95];
  const candles = makeCandles(closes);
  const signals = generateSignals('momentum', candles, { lookback: 12 });
  assert.ok(signals.some((s) => s.action === 'sell'), `expected a sell, got ${JSON.stringify(signals)}`);
});

test('Mean reversion: buy when price is 5% below its 20-candle average', () => {
  const closes = [...Array(19).fill(100), 90];
  const candles = makeCandles(closes);
  const signals = generateSignals('mean-reversion', candles, { meanRevMa: 20 });
  assert.deepEqual(signals, [{ t: 19, action: 'buy' }]);
});

test('Mean reversion: flat prices never signal a buy (z = 0 meets the exit rule, not the entry rule)', () => {
  const candles = makeCandles(Array(25).fill(100));
  const signals = generateSignals('mean-reversion', candles, { meanRevMa: 20 });
  assert.ok(signals.length > 0, 'expected exit-condition signals (z = 0 >= 0)');
  assert.ok(signals.every((s) => s.action === 'sell'), `flat prices must not signal a buy, got ${JSON.stringify(signals)}`);
});

test('validateParams rejects bad MA params (fast >= slow)', () => {
  assert.throws(() => validateParams('ma', { fast: 50, slow: 20 }), /2 <= fast < slow/);
  assert.throws(() => validateParams('ma', { fast: 1, slow: 50 }), /2 <= fast < slow/);
  assert.throws(() => validateParams('momentum', { lookback: 1 }), />= 2/);
  assert.throws(() => generateSignals('nope', makeCandles([1, 2, 3])), /unknown strategy/);
});

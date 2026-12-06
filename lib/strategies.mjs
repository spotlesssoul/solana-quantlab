// Strategy signal generators (QUANT-SPEC.md §1).
// A signal computed at the close of candle t executes at the OPEN of
// candle t+1 — never at the close of t (that price is the signal input).
// Every generator only reads candles[0..t] when deciding a signal at t:
// no look-ahead by construction (verified by the truncation test).
// All strategies: long-only, all-in, one position at a time.

export const STRATEGY_IDS = ['buy-hold', 'ma', 'momentum', 'mean-reversion'];

export const STRATEGY_META = {
  'buy-hold': {
    id: 'buy-hold',
    name: 'Buy & Hold',
    description: 'Baseline: buy at the open of the first candle, sell at the close of the last candle.',
    minCandles: () => 2,
  },
  ma: {
    id: 'ma',
    name: 'Moving Average Crossover',
    description: 'Long when the fast SMA crosses above the slow SMA; exit on the cross down.',
    // §5: a pool with fewer candles than the slow MA needs is excluded.
    minCandles: (p) => p.slow,
  },
  momentum: {
    id: 'momentum',
    name: 'Momentum',
    description: 'Long when the N-candle return exceeds +2%; exit when it turns negative.',
    minCandles: (p) => p.lookback + 1,
  },
  'mean-reversion': {
    id: 'mean-reversion',
    name: 'Mean Reversion',
    description: 'Long when price is 5% below its L-candle average; exit when it reverts to the average.',
    minCandles: (p) => p.meanRevMa,
  },
};

export function defaultParams(strategy) {
  return {
    fast: 20,
    slow: 50,
    lookback: 12,
    momentumEntry: 0.02,
    momentumExit: 0,
    meanRevMa: 20,
    meanRevEntry: -0.05,
  };
}

/** Validate strategy params (QUANT-SPEC.md §1.4). Throws on invalid input. */
export function validateParams(strategy, params) {
  const p = { ...defaultParams(strategy), ...params };
  const isInt = (v) => Number.isInteger(v);
  if (strategy === 'ma') {
    if (!isInt(p.fast) || !isInt(p.slow) || p.fast < 2 || p.slow <= p.fast) {
      throw new Error(`invalid MA params: need integers 2 <= fast < slow (got fast=${p.fast}, slow=${p.slow})`);
    }
  }
  if (strategy === 'momentum') {
    if (!isInt(p.lookback) || p.lookback < 2) {
      throw new Error(`invalid momentum params: lookback must be an integer >= 2 (got ${p.lookback})`);
    }
    if (!(p.momentumEntry > 0) || !(p.momentumExit < p.momentumEntry)) {
      throw new Error(`invalid momentum thresholds: need 0 <= exit < entry (got entry=${p.momentumEntry}, exit=${p.momentumExit})`);
    }
  }
  if (strategy === 'mean-reversion') {
    if (!isInt(p.meanRevMa) || p.meanRevMa < 2) {
      throw new Error(`invalid mean-reversion params: MA length must be an integer >= 2 (got ${p.meanRevMa})`);
    }
    if (!(p.meanRevEntry < 0)) {
      throw new Error(`invalid mean-reversion entry: deviation must be < 0 (got ${p.meanRevEntry})`);
    }
  }
  return p;
}

/**
 * Simple moving average series. sma[i] is the mean of closes[i-period+1..i],
 * or null where fewer than `period` closes exist. Computed with a sliding
 * window, so sma[i] only ever uses closes with index <= i.
 */
export function smaSeries(closes, period) {
  const out = new Array(closes.length).fill(null);
  if (!Number.isInteger(period) || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Generate signals for a strategy over candles (oldest-first).
 * Returns [{ t, action }] with action 'buy' | 'sell'; a signal at close of
 * candle t executes at the open of candle t+1 (handled by the engine).
 * Buy & Hold has no signals — the engine special-cases it (buy at open of
 * candle 0, sell at close of the last candle).
 */
export function generateSignals(strategy, candles, params = {}) {
  const p = validateParams(strategy, params);
  const closes = candles.map((c) => c.close);
  const signals = [];
  if (strategy === 'buy-hold') return signals;

  if (strategy === 'ma') {
    const smaF = smaSeries(closes, p.fast);
    const smaS = smaSeries(closes, p.slow);
    for (let t = 1; t < closes.length; t++) {
      if (smaF[t] === null || smaS[t] === null || smaF[t - 1] === null || smaS[t - 1] === null) continue;
      if (smaF[t - 1] <= smaS[t - 1] && smaF[t] > smaS[t]) signals.push({ t, action: 'buy' });
      else if (smaF[t - 1] >= smaS[t - 1] && smaF[t] < smaS[t]) signals.push({ t, action: 'sell' });
    }
    return signals;
  }

  if (strategy === 'momentum') {
    for (let t = p.lookback; t < closes.length; t++) {
      const mom = closes[t] / closes[t - p.lookback] - 1;
      if (mom > p.momentumEntry) signals.push({ t, action: 'buy' });
      else if (mom < p.momentumExit) signals.push({ t, action: 'sell' });
    }
    return signals;
  }

  if (strategy === 'mean-reversion') {
    const smaL = smaSeries(closes, p.meanRevMa);
    for (let t = p.meanRevMa - 1; t < closes.length; t++) {
      if (smaL[t] === null) continue;
      const z = (closes[t] - smaL[t]) / smaL[t];
      if (z < p.meanRevEntry) signals.push({ t, action: 'buy' });
      else if (z >= 0) signals.push({ t, action: 'sell' });
    }
    return signals;
  }

  throw new Error(`unknown strategy: ${strategy}`);
}

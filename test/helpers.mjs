// Shared test helpers.
export function makeCandles(closes, opens = null, { startTs = 1700000000, step = 3600 } = {}) {
  return closes.map((close, i) => {
    const open = opens ? opens[i] : close;
    return {
      timestamp: startTs + i * step,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      volume_usd: 1000,
    };
  });
}

/** assert |actual - expected| <= tol */
export function approx(actual, expected, tol, label = 'value') {
  if (typeof actual !== 'number' || Math.abs(actual - expected) > tol) {
    throw new Error(`${label}: expected ${expected} ± ${tol}, got ${actual}`);
  }
}

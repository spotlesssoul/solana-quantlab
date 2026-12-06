// Backtest engine (QUANT-SPEC.md §0, §3).
// Runs a strategy over a pool's OHLCV candles (oldest-first), applies the
// fee + slippage model to EVERY trade, records every trade, and produces
// the equity curve. Deterministic: same inputs → same outputs (no
// randomness, no wall-clock — timestamps come from the data only).
//
// Execution model:
// - A signal computed at the close of candle t executes at the OPEN of
//   candle t+1. Signals at the last candle can never execute (no t+1).
// - Buy & Hold: buy at the open of candle 0, sell at the close of the
//   last candle (forced exit).
// - Any open position is closed at the close of the last candle
//   (forced exit, executed at close[last]).
// - Fee f per side, slippage s on execution price, on EVERY trade:
//   entry: fee = f x equity; units = equity x (1-f) / (P_exec x (1+s)).
//   exit:  gross = units x P_exec x (1-s); fee = f x gross;
//          net proceeds = gross x (1-f).
// - Equity curve: E_i = cash_i + units_i x close_i (marked at close),
//   after processing any execution at candle i's open. E_0 = C0 when no
//   execution happens at the open of candle 0.
import { generateSignals, validateParams } from './strategies.mjs';

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function validateCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) {
    throw new Error('backtest needs at least 1 candle');
  }
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!isFiniteNumber(c.timestamp) || !isFiniteNumber(c.open) || !isFiniteNumber(c.close)
      || !isFiniteNumber(c.high) || !isFiniteNumber(c.low)) {
      throw new Error(`candle ${i} has a non-finite timestamp/open/high/low/close`);
    }
    if (c.open <= 0 || c.close <= 0 || c.high <= 0 || c.low <= 0) {
      throw new Error(`candle ${i} has a non-positive price`);
    }
    if (i > 0 && c.timestamp <= candles[i - 1].timestamp) {
      throw new Error(`candles must be sorted oldest-first (index ${i} not after ${i - 1})`);
    }
  }
}

/**
 * Run a backtest.
 * @param {Object} opts
 * @param {Array} opts.candles - oldest-first [{ timestamp, open, high, low, close, volume_usd }]
 * @param {string} opts.strategy - 'buy-hold' | 'ma' | 'momentum' | 'mean-reversion'
 * @param {Object} [opts.params] - strategy params (see lib/strategies.mjs)
 * @param {number} [opts.initialCapital=10000] - C0, must be > 0
 * @param {number} [opts.fee=0.003] - fee per side, 0–0.05
 * @param {number} [opts.slippage=0.0005] - slippage on execution price, 0–0.02
 * @returns {Object} result with trades, equityCurve, window, config echo
 */
export function runBacktest({ candles, strategy, params = {}, initialCapital = 10000, fee = 0.003, slippage = 0.0005 }) {
  validateCandles(candles);
  if (!(initialCapital > 0)) throw new Error(`initialCapital must be > 0 (got ${initialCapital})`);
  if (!(fee >= 0 && fee <= 0.05)) throw new Error(`fee must be 0–0.05 (got ${fee})`);
  if (!(slippage >= 0 && slippage <= 0.02)) throw new Error(`slippage must be 0–0.02 (got ${slippage})`);
  const p = validateParams(strategy, params);
  const M = candles.length;
  const f = fee;
  const s = slippage;

  // --- Build the execution schedule: { entryAt: Map<candleIndex, 'buy'>, exitAt: Map<candleIndex, 'sell'> }.
  const entryAt = new Map(); // candle index (execution at its open) -> true
  const exitAt = new Map();
  if (strategy === 'buy-hold') {
    entryAt.set(0, true); // buy at the open of the first candle
  } else {
    const signals = generateSignals(strategy, candles, p);
    let inPosition = false;
    for (const sig of signals) {
      const exec = sig.t + 1;
      if (exec >= M) continue; // no candle t+1 to execute at
      if (sig.action === 'buy' && !inPosition) {
        entryAt.set(exec, true);
        inPosition = true;
      } else if (sig.action === 'sell' && inPosition) {
        exitAt.set(exec, true);
        inPosition = false;
      }
      // A buy while long / a sell while flat is ignored (one position).
    }
  }

  // --- Execute candle by candle.
  let cash = initialCapital;
  let units = 0;
  let openTrade = null;
  const trades = [];
  const equityCurve = new Array(M);

  function executeEntry(i) {
    const price = candles[i].open; // raw execution price
    const entryFee = f * cash;
    const entryEquity = cash;
    const entryUnits = (cash * (1 - f)) / (price * (1 + s));
    const entrySlippage = entryUnits * price * s;
    cash = 0;
    units = entryUnits;
    openTrade = {
      entryIndex: i,
      entryTimestamp: candles[i].timestamp,
      entryPrice: price,
      entryPriceWithSlippage: price * (1 + s),
      units: entryUnits,
      entryFee,
      entrySlippage,
      entryEquity,
    };
  }

  function executeExit(i, price, forced) {
    const gross = units * price * (1 - s);
    const exitFee = f * gross;
    const netProceeds = gross * (1 - f);
    const exitSlippage = units * price * s;
    const grossPnl = units * (price - openTrade.entryPrice);
    const feesPaid = openTrade.entryFee + exitFee;
    const slippageCost = openTrade.entrySlippage + exitSlippage;
    const netPnl = grossPnl - feesPaid - slippageCost;
    trades.push({
      ...openTrade,
      exitIndex: i,
      exitTimestamp: candles[i].timestamp,
      exitPrice: price,
      exitPriceWithSlippage: price * (1 - s),
      exitFee,
      exitSlippage,
      forced,
      feesPaid,
      slippageCost,
      grossPnl,
      netPnl,
      returnPct: netPnl / openTrade.entryEquity,
      holdingCandles: i - openTrade.entryIndex + 1, // execution candle to exit candle, inclusive
    });
    cash = netProceeds;
    units = 0;
    openTrade = null;
  }

  for (let i = 0; i < M; i++) {
    if (entryAt.has(i) && !openTrade) executeEntry(i);
    if (exitAt.has(i) && openTrade) executeExit(i, candles[i].open, false);
    if (i === M - 1 && openTrade) executeExit(i, candles[i].close, true); // forced exit at close
    equityCurve[i] = cash + units * candles[i].close;
  }

  return {
    strategy,
    params: p,
    initialCapital,
    fee: f,
    slippage: s,
    candles: M,
    firstTimestamp: candles[0].timestamp,
    lastTimestamp: candles[M - 1].timestamp,
    trades,
    equityCurve,
    finalEquity: equityCurve[M - 1],
  };
}

// Solana QuantLab — web server (Phase 3).
// Node.js built-in http only. No framework, no build step, no CDN.
// The browser NEVER calls CoinGecko/GeckoTerminal directly: all upstream
// calls happen here, behind the rate limiters + disk cache in lib/.
// The Analyst key (if configured in .env) is used ONLY server-side by
// lib/coingecko.mjs; it is NEVER sent to the browser, logged, or displayed
// — /api/health reports only a boolean `keyConfigured`.
//
// Routes:
//   GET  /                     -> public/index.html
//   GET  /styles.css /app.js /vendor/chart.umd.min.js
//   GET  /api/health           -> { ok, uptimeSec, snapshots, ohlcvCached, keyConfigured, limits }
//   GET  /api/universe         -> universe summary + DEX breakdown + creation range
//   GET  /api/universe/pools?page=&limit=&q=&status=&dex=&sort=
//                                -> paginated pools with OHLCV coverage
//   GET  /api/pools/:address   -> pool detail + OHLCV coverage + strategy readiness
//   POST /api/backtest         -> run ONE strategy on one pool; KPI cards + trade log
//                                + equity curve (Strategy vs Buy & Hold) + drawdown
//   POST /api/compare          -> run ALL 4 strategies on one pool; metrics + curves
//   GET  /api/runs             -> recent backtest runs (persisted in data/runs.json)
//
// Host/port: HOST (default 127.0.0.1) and PORT (default 3000) from
// process.env take precedence over .env (same fix as the Analytics project).
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, extname, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './lib/config.mjs';
import { loadUniverse } from './lib/universe.mjs';
import { getOhlcvCached, loadCachedOhlcv } from './lib/ohlcv-cache.mjs';
import { runBacktest } from './lib/backtest.mjs';
import { computeMetrics } from './lib/metrics.mjs';
import { STRATEGY_META, STRATEGY_IDS, validateParams } from './lib/strategies.mjs';
import { assertValidPoolAddress } from './lib/validate.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const STARTED = Date.now();
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const RUNS_PATH = join(ROOT, 'data', 'runs.json');
const MAX_CHART_POINTS = 1500;
const MAX_COMPARE_POINTS = 500;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function sendStatic(res, reqPath) {
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const file = join(PUBLIC, rel);
  // Prevent directory traversal: resolved path must stay under public/.
  // Use path.relative so the check works on every OS: on Windows, join()
  // produces backslashes, so a literal PUBLIC + '/' prefix never matches
  // (that bug made every file except index.html return 403 on Windows).
  const relToPublic = relative(PUBLIC, file);
  if (relToPublic.startsWith('..') || isAbsolute(relToPublic)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------
// OHLCV coverage map (which pools have cached candles, per timeframe).
// Built by scanning data/ohlcv/; cached in memory and rebuilt only when the
// directory listing (names + sizes + mtimes) changes.
// ---------------------------------------------------------------------------
let coverageCache = { sig: null, map: new Map() };

function coverageMap() {
  const dir = config.ohlcvDir;
  let sig = '';
  try {
    sig = readdirSync(dir).sort().map((f) => {
      try { const st = statSync(join(dir, f)); return `${f}:${st.size}:${st.mtimeMs}`; } catch { return f; }
    }).join('|');
  } catch { sig = ''; }
  if (sig === coverageCache.sig) return coverageCache.map;
  const map = new Map();
  try {
    for (const f of readdirSync(dir)) {
      const m = f.match(/^([A-Za-z0-9]+)-(day|hour|minute)\.json$/);
      if (!m) continue;
      try {
        const p = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const entry = map.get(m[1]) || {};
        entry[m[2]] = {
          candles: p.candles ?? (p.ohlcv ? p.ohlcv.length : 0),
          first: p.first_timestamp ?? null,
          last: p.last_timestamp ?? null,
          source: p.ohlcv_source || null,
        };
        map.set(m[1], entry);
      } catch { /* corrupt cache file: ignore it */ }
    }
  } catch { /* no ohlcv dir yet */ }
  coverageCache = { sig, map };
  return map;
}

function poolWithCoverage(u, cov) {
  return {
    address: u.address,
    name: u.name,
    pool_name: u.pool_name,
    pool_created_at: u.pool_created_at,
    dex_id: u.dex_id,
    dex_name: u.dex_name,
    base_symbol: u.base_symbol,
    quote_symbol: u.quote_symbol,
    first_seen_at: u.first_seen_at,
    last_seen_at: u.last_seen_at,
    status: u.status,
    last_reserve_usd: u.last_reserve_usd,
    last_price_usd: u.last_price_usd,
    ohlcv: cov.get(u.address) || {},
  };
}

// ---------------------------------------------------------------------------
// Runs log (persisted): every backtest run, newest first, max 50.
// Real runs only — this is what Overview's "recent activity" shows.
// ---------------------------------------------------------------------------
function loadRuns() {
  try {
    const runs = JSON.parse(readFileSync(RUNS_PATH, 'utf8'));
    return Array.isArray(runs) ? runs : [];
  } catch { return []; }
}

function logRun(entry) {
  const runs = loadRuns();
  runs.unshift({ id: `run-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, time: new Date().toISOString(), ...entry });
  try { writeFileSync(RUNS_PATH, JSON.stringify(runs.slice(0, 50), null, 2)); } catch { /* disk full? keep going */ }
  return runs[0];
}

// ---------------------------------------------------------------------------
// Backtest core (shared by /api/backtest and /api/compare).
// ---------------------------------------------------------------------------
function toNumber(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseBacktestInput(body) {
  const strategy = typeof body.strategy === 'string' ? body.strategy : 'ma';
  if (!STRATEGY_META[strategy]) throw new Error(`unknown strategy '${strategy}'`);
  const pool = typeof body.pool === 'string' && body.pool.trim() ? body.pool.trim() : null;
  if (!pool) throw new Error('pool address is required');
  // Security: the pool address becomes a filesystem path (data/ohlcv/<address>-<timeframe>.json).
  // Reject anything that is not a Solana base58 address — including "../" — with a clear error.
  assertValidPoolAddress(pool);
  const timeframe = body.timeframe || 'hour';
  if (!['day', 'hour', 'minute'].includes(timeframe)) throw new Error('timeframe must be day, hour, or minute');
  const capital = toNumber(body.capital, 10000);
  const fee = toNumber(body.fee, 0.003);
  const slippage = toNumber(body.slippage, 0.0005);
  const params = {
    fast: toNumber(body.fast, 20),
    slow: toNumber(body.slow, 50),
    lookback: toNumber(body.lookback, 12),
    meanRevMa: toNumber(body.meanRevMa, 20),
    momentumEntry: toNumber(body.momentumEntry, 0.02),
    momentumExit: toNumber(body.momentumExit, 0),
    meanRevEntry: toNumber(body.meanRevEntry, -0.05),
  };
  // validateParams throws on invalid strategy params (fast >= slow, etc.).
  validateParams(strategy, params);
  if (!(capital > 0)) throw new Error('initial capital must be > 0');
  if (!(fee >= 0 && fee <= 0.05)) throw new Error('fee must be 0–0.05');
  if (!(slippage >= 0 && slippage <= 0.02)) throw new Error('slippage must be 0–0.02');
  // Optional date-range trim (must lie inside the available window; the
  // server enforces this by slicing — an empty range means "full history").
  let startTs = null;
  let endTs = null;
  if (body.startDate) {
    const t = Date.parse(`${body.startDate}T00:00:00Z`);
    if (Number.isFinite(t)) startTs = Math.floor(t / 1000);
  }
  if (body.endDate) {
    const t = Date.parse(`${body.endDate}T00:00:00Z`);
    if (Number.isFinite(t)) endTs = Math.floor(t / 1000) + 86400;
  }
  if (startTs !== null && endTs !== null && startTs >= endTs) throw new Error('start date must be before end date');
  return { strategy, pool, timeframe, capital, fee, slippage, params, startTs, endTs };
}

function downsampleIndices(n, max) {
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const idx = [];
  const step = (n - 1) / (max - 1);
  for (let i = 0; i < max - 1; i++) idx.push(Math.floor(i * step));
  idx.push(n - 1);
  return [...new Set(idx)];
}

function drawdownSeries(equityCurve) {
  let peak = equityCurve[0];
  const out = new Array(equityCurve.length);
  for (let i = 0; i < equityCurve.length; i++) {
    if (equityCurve[i] > peak) peak = equityCurve[i];
    out[i] = peak > 0 ? (peak - equityCurve[i]) / peak : 0;
  }
  return out;
}

async function runOne(input) {
  const universe = loadUniverse();
  const pool = universe.pools.find((p) => p.address === input.pool);
  const poolInfo = pool ? poolWithCoverage(pool, coverageMap()) : {
    address: input.pool, name: null, pool_name: null, pool_created_at: null,
    dex_id: null, dex_name: null, base_symbol: null, quote_symbol: null,
    first_seen_at: null, last_seen_at: null, status: 'unknown',
    last_reserve_usd: null, last_price_usd: null, ohlcv: {},
  };

  // OHLCV: disk cache first, else fetch (Pro API when the key is set,
  // keyless GeckoTerminal otherwise — lib/ohlcv-cache.mjs).
  let cached = loadCachedOhlcv(input.pool, input.timeframe);
  let source;
  if (!cached) {
    const fetched = await getOhlcvCached(input.pool, input.timeframe, { poolCreatedAt: pool?.pool_created_at || null });
    cached = fetched;
    source = fetched.fromCache ? 'disk cache' : (fetched.ohlcv_source || 'geckoterminal');
  } else {
    source = 'disk cache';
  }
  let candles = cached.ohlcv || [];
  if (input.startTs !== null) candles = candles.filter((c) => c.timestamp >= input.startTs);
  if (input.endTs !== null) candles = candles.filter((c) => c.timestamp < input.endTs);
  if (candles.length === 0) {
    return { ok: true, excluded: { reason: `No ${input.timeframe} OHLCV in the selected window for this pool.`, candles: 0, needed: 1 }, pool: poolInfo, strategy: input.strategy, timeframe: input.timeframe };
  }

  // Warm-up exclusion (QUANT-SPEC §5): a pool with fewer candles than its
  // strategy needs is excluded, with a clear message — never run on
  // insufficient data.
  const minCandles = STRATEGY_META[input.strategy].minCandles(input.params);
  if (candles.length < minCandles) {
    return {
      ok: true,
      excluded: {
        reason: `Pool excluded for ${STRATEGY_META[input.strategy].name}: ${candles.length} ${input.timeframe} candles, needs ${minCandles} (warm-up).`,
        candles: candles.length, needed: minCandles,
      },
      pool: poolInfo, strategy: input.strategy, timeframe: input.timeframe,
      window: { first: candles[0].timestamp, last: candles[candles.length - 1].timestamp, candles: candles.length },
    };
  }

  const result = runBacktest({
    candles, strategy: input.strategy, params: input.params,
    initialCapital: input.capital, fee: input.fee, slippage: input.slippage,
  });
  const metrics = computeMetrics(result, input.timeframe);
  const bh = runBacktest({ candles, strategy: 'buy-hold', params: {}, initialCapital: input.capital, fee: input.fee, slippage: input.slippage });
  const bhMetrics = computeMetrics(bh, input.timeframe);

  // Chart series (Strategy vs Buy & Hold), downsampled for the browser.
  const idx = downsampleIndices(candles.length, MAX_CHART_POINTS);
  const dd = drawdownSeries(result.equityCurve);
  const chart = {
    timestamps: idx.map((i) => candles[i].timestamp),
    strategy: idx.map((i) => result.equityCurve[i]),
    buyHold: idx.map((i) => bh.equityCurve[i]),
    drawdown: idx.map((i) => dd[i]),
  };
  const window = {
    first: result.firstTimestamp, last: result.lastTimestamp,
    candles: result.candles, days: +(((result.lastTimestamp - result.firstTimestamp) / 86400).toFixed(1)),
  };
  return {
    ok: true,
    pool: poolInfo,
    strategy: input.strategy,
    strategyName: STRATEGY_META[input.strategy].name,
    params: result.params,
    timeframe: input.timeframe,
    capital: input.capital, fee: input.fee, slippage: input.slippage,
    window, source,
    metrics, buyHoldMetrics: bhMetrics,
    chart,
    tradePnl: result.trades.map((t, i) => ({ n: i + 1, net: t.netPnl, win: t.netPnl > 0 })),
    trades: result.trades,
    excluded: null,
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------
function handleHealth(res) {
  let universe = null;
  try { universe = loadUniverse(); } catch { /* no snapshots yet */ }
  const cov = coverageMap();
  sendJson(res, 200, {
    ok: true,
    uptimeSec: Math.floor((Date.now() - STARTED) / 1000),
    snapshots: universe ? {
      dates: universe.snapshot_dates, latest: universe.latest_date,
      total: universe.total, active: universe.active, inactive: universe.inactive,
    } : null,
    ohlcvCachedPools: cov.size,
    keyConfigured: Boolean(config.coingeckoApiKey),
    limits: { geckoterminalPerMin: config.gtRatePerMin, coingeckoProPerMin: config.cgProRatePerMin },
  });
}

function handleUniverse(res) {
  const u = loadUniverse();
  const byDex = new Map();
  for (const p of u.pools) byDex.set(p.dex_name || p.dex_id || 'unknown', (byDex.get(p.dex_name || p.dex_id || 'unknown') || 0) + 1);
  const created = u.pools.map((p) => p.pool_created_at).filter(Boolean).sort();
  sendJson(res, 200, {
    total: u.total, active: u.active, inactive: u.inactive,
    snapshot_dates: u.snapshot_dates, latest_date: u.latest_date,
    dexBreakdown: [...byDex.entries()].sort((a, b) => b[1] - a[1]).map(([dex, count]) => ({ dex, count })),
    creationRange: created.length ? { first: created[0], last: created[created.length - 1] } : null,
    ohlcvCachedPools: coverageMap().size,
  });
}

function handleUniversePools(res, url) {
  const u = loadUniverse();
  const cov = coverageMap();
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const status = url.searchParams.get('status') || 'all';
  const dex = url.searchParams.get('dex') || '';
  const sort = url.searchParams.get('sort') || 'newest';
  const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50) || 50));
  let pools = u.pools;
  if (status !== 'all') pools = pools.filter((p) => p.status === status);
  if (dex) pools = pools.filter((p) => (p.dex_id || p.dex_name) === dex);
  if (q) {
    pools = pools.filter((p) => [p.address, p.name, p.pool_name, p.base_symbol, p.quote_symbol, p.dex_name]
      .filter(Boolean).some((s) => s.toLowerCase().includes(q)));
  }
  pools = [...pools].sort((a, b) => sort === 'oldest'
    ? (a.first_seen_at || '').localeCompare(b.first_seen_at || '')
    : (b.first_seen_at || '').localeCompare(a.first_seen_at || ''));
  const total = pools.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const slice = pools.slice((page - 1) * limit, page * limit).map((p) => poolWithCoverage(p, cov));
  sendJson(res, 200, { page, limit, total, pages, pools: slice });
}

function handlePoolDetail(res, address) {
  const u = loadUniverse();
  const cov = coverageMap();
  const pool = u.pools.find((p) => p.address === address);
  if (!pool) { sendJson(res, 404, { ok: false, error: 'pool not in universe' }); return; }
  const entry = poolWithCoverage(pool, cov);
  const readiness = STRATEGY_IDS.map((id) => {
    const need = STRATEGY_META[id].minCandles({ fast: 20, slow: 50, lookback: 12, meanRevMa: 20 });
    const hourCandles = entry.ohlcv.hour?.candles ?? null;
    return {
      id, name: STRATEGY_META[id].name, minCandles: need,
      cachedHourCandles: hourCandles,
      ready: hourCandles === null ? 'unknown' : hourCandles >= need,
      reason: hourCandles === null
        ? 'OHLCV not fetched yet — run a backtest to fetch it'
        : hourCandles >= need ? `ready (${hourCandles} hourly candles)` : `needs ${need} hourly candles, has ${hourCandles}`,
    };
  });
  sendJson(res, 200, { pool: entry, readiness });
}

async function handleBacktest(req, res) {
  let body;
  try { body = await readJsonBody(req); } catch (e) { sendJson(res, 400, { ok: false, error: `invalid request body: ${e.message}` }); return; }
  let input;
  try { input = parseBacktestInput(body); } catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
  try {
    const result = await runOne(input);
    if (!result.excluded) {
      logRun({
        strategy: input.strategy, strategyName: STRATEGY_META[input.strategy].name,
        pool: input.pool, poolName: result.pool.pool_name || result.pool.name || input.pool,
        timeframe: input.timeframe, netPnl: result.metrics.netPnl, netReturn: result.metrics.netReturn,
        totalTrades: result.metrics.totalTrades, winRate: result.metrics.winRate,
        maxDdPct: result.metrics.maxDrawdown.pct, source: 'single',
      });
    }
    sendJson(res, 200, result);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: e.message });
  }
}

async function handleCompare(req, res) {
  let body;
  try { body = await readJsonBody(req); } catch (e) { sendJson(res, 400, { ok: false, error: `invalid request body: ${e.message}` }); return; }
  // Compare runs all 4 strategies on the same pool/window; the strategy
  // field in the body is ignored (params still come from the body).
  // `log: false` skips the runs log (used by the Overview auto-load, so a
  // page view does not fill the log with runs the user did not start).
  let base;
  try { base = parseBacktestInput({ ...body, strategy: 'ma' }); } catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
  const shouldLog = body.log !== false;
  try {
    const results = [];
    let shared = null;
    for (const id of STRATEGY_IDS) {
      const r = await runOne({ ...base, strategy: id });
      if (r.excluded) {
        results.push({ strategy: id, strategyName: STRATEGY_META[id].name, excluded: r.excluded, metrics: null });
        continue;
      }
      // Shared chart axis (same pool/window for all strategies).
      if (!shared) {
        const idx = downsampleIndices(r.chart.timestamps.length, MAX_COMPARE_POINTS);
        shared = { timestamps: idx.map((i) => r.chart.timestamps[i]), series: {} };
      }
      const idx = downsampleIndices(r.chart.timestamps.length, MAX_COMPARE_POINTS);
      shared.series[id] = idx.map((i) => r.chart.strategy[i]);
      results.push({
        strategy: id, strategyName: STRATEGY_META[id].name,
        metrics: r.metrics, excluded: null,
        window: r.window, source: r.source,
      });
      if (shouldLog) {
        logRun({
          strategy: id, strategyName: STRATEGY_META[id].name,
          pool: base.pool, poolName: r.pool.pool_name || r.pool.name || base.pool,
          timeframe: base.timeframe, netPnl: r.metrics.netPnl, netReturn: r.metrics.netReturn,
          totalTrades: r.metrics.totalTrades, winRate: r.metrics.winRate,
          maxDdPct: r.metrics.maxDrawdown.pct, source: 'compare',
        });
      }
    }
    const universe = loadUniverse();
    const pool = universe.pools.find((p) => p.address === base.pool);
    sendJson(res, 200, {
      ok: true,
      pool: pool ? poolWithCoverage(pool, coverageMap()) : { address: base.pool },
      timeframe: base.timeframe,
      window: results.find((r) => r.window)?.window || null,
      source: results.find((r) => r.source)?.source || null,
      results, chart: shared,
    });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: e.message });
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const path = url.pathname;
    if (req.method === 'GET' && path === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (req.method === 'GET' && path === '/api/health') return handleHealth(res);
    if (req.method === 'GET' && path === '/api/universe') return handleUniverse(res);
    if (req.method === 'GET' && path === '/api/universe/pools') return handleUniversePools(res, url);
    if (req.method === 'GET' && path === '/api/runs') return sendJson(res, 200, { runs: loadRuns() });
    if (req.method === 'GET' && path.startsWith('/api/pools/')) {
      const address = decodeURIComponent(path.slice('/api/pools/'.length)).split('/')[0];
      return handlePoolDetail(res, address);
    }
    if (req.method === 'POST' && path === '/api/backtest') return handleBacktest(req, res);
    if (req.method === 'POST' && path === '/api/compare') return handleCompare(req, res);
    if (req.method === 'GET') return sendStatic(res, path);
    res.writeHead(405); res.end('method not allowed');
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Solana QuantLab listening on http://${HOST}:${PORT}`);
});

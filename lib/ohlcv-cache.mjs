// OHLCV fetch + local disk cache.
// Source selection: CoinGecko Pro API (Analyst key, when configured) first
// — higher rate limit, 5 months of data — with keyless GeckoTerminal as the
// fallback on any Pro error. With no key, GeckoTerminal is the only source.
// Either way the cache format is identical (oldest-first, paged via
// before_timestamp), so the backtest engine never knows which source
// supplied the candles; the source is recorded in the cache meta.
// GeckoTerminal is keyless. Candles are fetched per pool, paged backwards
// via before_timestamp, de-duplicated, sorted OLDEST-FIRST (the endpoint
// returns newest-first), and cached to data/ohlcv/<address>-<timeframe>.json
// so repeated backtests do not re-fetch. Historical candles are immutable,
// so the cache is authoritative once written; a --refresh flag re-fetches.
// OHLCV has NO reserve/liquidity — price + volume only (see Day-1 findings).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.mjs';
import { getOhlcv } from './geckoterminal.mjs';
import { getOhlcvPro } from './coingecko.mjs';
import { assertValidPoolAddress } from './validate.mjs';

const MAX_PAGES = 10; // safety bound: 10 pages x 1000 candles
const PAGE_LIMIT = 1000; // endpoint max (verified Day 1: 1001 -> HTTP 400)

function cachePath(address, timeframe) {
  // Defense in depth: the address is validated at every input boundary
  // (server parseBacktestInput, CLI --pool / --fetch-ohlcv), AND here, so
  // no caller can ever turn a crafted address into a path escape.
  assertValidPoolAddress(address);
  return join(config.ohlcvDir, `${address}-${timeframe}.json`);
}

export function loadCachedOhlcv(address, timeframe = 'hour') {
  const path = cachePath(address, timeframe);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function saveCachedOhlcv(address, timeframe, candles, meta = {}) {
  mkdirSync(config.ohlcvDir, { recursive: true });
  const payload = {
    address,
    timeframe,
    fetched_at: new Date().toISOString(),
    candles: candles.length,
    first_timestamp: candles.length ? candles[0].timestamp : null,
    last_timestamp: candles.length ? candles[candles.length - 1].timestamp : null,
    ...meta,
    ohlcv: candles,
  };
  writeFileSync(cachePath(address, timeframe), JSON.stringify(payload));
  return payload;
}

/**
 * Fetch a pool's FULL OHLCV history for a timeframe (paged backwards until
 * the pool's creation time is reached, a page comes back empty, or the page
 * bound is hit). Returns the cache payload (candles oldest-first).
 * `poolCreatedAt` (ISO string) is optional; without it, paging stops when a
 * page returns no new candles.
 */
export async function fetchAndCacheOhlcv(address, timeframe = 'hour', { poolCreatedAt = null, refresh = false } = {}) {
  if (!refresh) {
    const cached = loadCachedOhlcv(address, timeframe);
    if (cached) return { ...cached, fromCache: true };
  }
  const createdTs = poolCreatedAt ? Math.floor(new Date(poolCreatedAt).getTime() / 1000) : null;
  const byTs = new Map();
  let before = null;
  let pages = 0;
  let lastError = null;
  let historyBoundary = null;
  let ohlcvSource = config.coingeckoApiKey ? 'coingecko-pro' : 'geckoterminal';
  let sourceFallback = null;
  // One page fetch through the chosen source; on a Pro error, fall back to
  // keyless GeckoTerminal for this and all remaining pages (the Pro failure
  // is recorded, not fatal — the build is never blocked by the key).
  async function fetchPage(addr, tf, opts) {
    if (ohlcvSource === 'coingecko-pro') {
      const r = await getOhlcvPro(addr, tf, opts);
      if (r.ok) return r;
      sourceFallback = `pro-api error (${r.error}) — fell back to keyless GeckoTerminal`;
      ohlcvSource = 'geckoterminal';
      return getOhlcv(addr, tf, opts);
    }
    return getOhlcv(addr, tf, opts);
  }
  for (; pages < MAX_PAGES; pages++) {
    const r = await fetchPage(address, timeframe, { limit: PAGE_LIMIT, before });
    if (!r.ok) {
      // Day-1 finding (verified 6 Dec 2026): the free endpoint rejects a
      // before_timestamp older than ~6 months with HTTP 401. That is the
      // retrievable-history boundary, NOT a transient error — the candles
      // fetched so far are complete for the reachable window. A failure on
      // the FIRST page (before=null) is a real error instead.
      if (before !== null && r.error === 'HTTP 401') {
        historyBoundary = 'before_timestamp older than ~6 months rejected (HTTP 401) — history boundary reached';
      } else {
        lastError = r.error;
      }
      break;
    }
    if (r.data.length === 0) break;
    let added = 0;
    for (const c of r.data) {
      if (!byTs.has(c.timestamp)) {
        byTs.set(c.timestamp, c);
        added++;
      }
    }
    // Oldest candle on this page (endpoint returns newest-first).
    const oldest = Math.min(...r.data.map((c) => c.timestamp));
    if (added === 0) break; // no new candles — paging exhausted
    if (createdTs && oldest <= createdTs) break; // reached pool creation
    before = oldest;
  }
  const candles = [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
  const payload = saveCachedOhlcv(address, timeframe, candles, {
    pages_fetched: pages + 1,
    fetch_error: lastError,
    history_boundary: historyBoundary,
    pool_created_at: poolCreatedAt,
    ohlcv_source: ohlcvSource,
    source_fallback: sourceFallback,
  });
  return { ...payload, fromCache: false };
}

/** Convenience: cached OHLCV for a pool, fetching (and caching) if absent. */
export async function getOhlcvCached(address, timeframe = 'hour', opts = {}) {
  const cached = loadCachedOhlcv(address, timeframe);
  if (cached && !opts.refresh) return { ...cached, fromCache: true };
  return fetchAndCacheOhlcv(address, timeframe, opts);
}

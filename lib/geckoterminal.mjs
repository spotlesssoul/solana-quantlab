// GeckoTerminal public API (api.geckoterminal.com/api/v2) — keyless, free.
// Documented rate limit: 30 calls/min. We self-cap at config.gtRatePerMin.
// Ported from the Analytics project (lib/geckoterminal.mjs, getOhlcv +
// gtFetch transport). Phase 1 needs OHLCV only — the pool-list functions
// are NOT ported because the universe comes from our own snapshot files,
// not from live pool lists. OHLCV is cached to disk (lib/ohlcv-cache.mjs),
// not in memory, so gtFetch has no cache layer here.
import { config } from './config.mjs';
import { createLimiter } from './ratelimit.mjs';

const limiter = createLimiter(config.gtRatePerMin, 'geckoterminal');
const NETWORK = config.network;

async function gtFetch(path) {
  let res;
  // Retry 429s with backoff: the VM's egress IP is shared, and upstream
  // 429'd once during burst testing even below the documented 30/min.
  const backoffs = [10000, 25000];
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      res = await limiter.schedule(async () => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 15000);
        try {
          return await fetch(`${config.gtBase}${path}`, {
            headers: { accept: 'application/json' },
            signal: ctrl.signal,
          });
        } finally {
          clearTimeout(t);
        }
      });
    } catch (err) {
      return { ok: false, error: `network/timeout: ${err.message}` };
    }
    if (res.status !== 429) break;
    if (attempt === backoffs.length) {
      return { ok: false, error: 'rate limited (429) after retries — back off and retry later' };
    }
    await new Promise((r) => setTimeout(r, backoffs[attempt]));
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  let json;
  try {
    json = await res.json();
  } catch {
    return { ok: false, error: 'invalid JSON from upstream' };
  }
  return { ok: true, data: json };
}

/**
 * OHLCV candles. Response rows: [timestamp, open, high, low, close, volume].
 * NO liquidity/reserve in OHLCV — only price + volume history.
 * timeframe: day | hour | minute. aggregate: bucket size. limit: max candles.
 * before_timestamp: paginate backwards (walks back past 30 days).
 * include_empty_intervals: zero-trade periods appear as explicit zero-volume
 * candles instead of being omitted. A candle still absent after that is
 * "no data", not zero.
 */
export async function getOhlcv(address, timeframe = 'day', { aggregate = 1, limit = 30, before = null, include_empty_intervals = false } = {}) {
  const q = new URLSearchParams({ aggregate: String(aggregate), limit: String(limit) });
  if (before) q.set('before_timestamp', String(before));
  if (include_empty_intervals) q.set('include_empty_intervals', 'true');
  const r = await gtFetch(`/networks/${NETWORK}/pools/${address}/ohlcv/${timeframe}?${q}`);
  if (!r.ok) return r;
  const rows = r.data.data?.attributes?.ohlcv_list || [];
  return {
    ok: true,
    data: rows.map(([ts, o, h, l, c, v]) => ({
      timestamp: ts,
      open: o,
      high: h,
      low: l,
      close: c,
      volume_usd: v,
    })),
  };
}

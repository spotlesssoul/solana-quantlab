// CoinGecko Pro API (api v3) — Analyst plan, free hackathon claim.
// Used ONLY when COINGECKO_API_KEY is present (config.coingeckoApiKey).
// Same onchain OHLCV endpoint shape as GeckoTerminal, so the return value
// is identical to lib/geckoterminal.mjs getOhlcv and the two sources are
// interchangeable in lib/ohlcv-cache.mjs. The key is sent ONLY as the
// x-cg-pro-api-key header; it is never logged, never put in a URL, and
// never stored anywhere except process.env / .env (mode 600, gitignored).
import { config } from './config.mjs';
import { createLimiter } from './ratelimit.mjs';

const limiter = createLimiter(config.cgProRatePerMin, 'coingecko-pro');
const NETWORK = config.network;

async function cgFetch(path) {
  let res;
  const backoffs = [5000, 15000];
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      res = await limiter.schedule(async () => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 15000);
        try {
          return await fetch(`${config.cgProBase}${path}`, {
            headers: { accept: 'application/json', 'x-cg-pro-api-key': config.coingeckoApiKey },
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
 * OHLCV candles via the Pro API. Same arguments and return shape as
 * getOhlcv in lib/geckoterminal.mjs: rows [timestamp, open, high, low,
 * close, volume] → [{ timestamp, open, high, low, close, volume_usd }].
 * Returns { ok: false, error } when the key is absent or the call fails —
 * the caller (lib/ohlcv-cache.mjs) falls back to keyless GeckoTerminal.
 */
export async function getOhlcvPro(address, timeframe = 'day', { aggregate = 1, limit = 30, before = null, include_empty_intervals = false } = {}) {
  if (!config.coingeckoApiKey) return { ok: false, error: 'no CoinGecko API key configured' };
  const q = new URLSearchParams({ aggregate: String(aggregate), limit: String(limit) });
  if (before) q.set('before_timestamp', String(before));
  if (include_empty_intervals) q.set('include_empty_intervals', 'true');
  const r = await cgFetch(`/onchain/networks/${NETWORK}/pools/${address}/ohlcv/${timeframe}?${q}`);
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

/** Minimal liveness check (ping). Returns { ok: true } when the key works. */
export async function pingPro() {
  if (!config.coingeckoApiKey) return { ok: false, error: 'no CoinGecko API key configured' };
  const r = await cgFetch('/ping');
  return r.ok ? { ok: true } : r;
}

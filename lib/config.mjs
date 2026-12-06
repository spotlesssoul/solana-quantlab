// Configuration — no secrets here. GeckoTerminal is keyless; the backtester
// is designed to run with NO API key. An optional CoinGecko Analyst key
// (free hackathon claim, received 6 Dec 2026) is loaded from app/.env
// (mode 600, gitignored) and used ONLY as the Pro API OHLCV source where it
// improves on keyless GeckoTerminal. The key is NEVER hardcoded, logged,
// or committed — it lives in process.env / .env only.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency): KEY=VALUE lines, # comments, quotes
// stripped. Only fills variables not already set in the environment.
function loadDotEnv() {
  const envPath = join(ROOT, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = val;
  }
}
loadDotEnv();

export const config = {
  // GeckoTerminal public API: documented 30 calls/min, free, no key.
  // We cap ourselves at 20/min (same as the Analytics project): during
  // verification a 429 was observed after parallel bursts, so the self-cap
  // is deliberately below the documented limit and gtFetch retries 429s.
  gtRatePerMin: 20,
  gtBase: 'https://api.geckoterminal.com/api/v2',
  network: 'solana',
  rootDir: ROOT,
  snapshotsDir: join(ROOT, 'data', 'snapshots'),
  ohlcvDir: join(ROOT, 'data', 'ohlcv'),
  // CoinGecko Pro API (Analyst plan, free hackathon claim). Only used when
  // COINGECKO_API_KEY is present in the environment / .env. Higher rate
  // limit (10k/min documented; we self-cap far below), 5 months of data,
  // 100 pools. Keyless GeckoTerminal remains the fallback — the build is
  // NOT blocked by the key.
  coingeckoApiKey: process.env.COINGECKO_API_KEY || null,
  cgProBase: 'https://pro-api.coingecko.com/api/v3',
  cgProRatePerMin: 100,
};

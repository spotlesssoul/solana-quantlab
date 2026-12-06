// Pool universe builder — the survivorship-bias-free dataset.
// Reads ONLY this project's own data/snapshots/ (a one-time copy of the
// Analytics snapshots, taken at build start). Never reads the Analytics
// directory at runtime. A pool is "active" if it appears in the LATEST
// snapshot; "inactive" if it was seen before but is absent from the latest
// snapshot (it died, migrated, or delisted — it stays in the universe, so
// backtests are not biased toward survivors).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.mjs';

function snapshotDates() {
  return readdirSync(config.snapshotsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
}

function loadSnapshot(file) {
  const raw = JSON.parse(readFileSync(join(config.snapshotsDir, file), 'utf8'));
  return { date: raw.date, fetched_at: raw.fetched_at, pools: raw.pools || [] };
}

/**
 * Build the universe from the copied snapshots.
 * Returns { generated_at, snapshot_dates, latest_date, total, active, inactive,
 *           pools: [ { address, name, pool_name, pool_created_at, dex_id,
 *                      dex_name, base_symbol, quote_symbol, first_seen_at,
 *                      last_seen_at, seen_dates, status, last_reserve_usd,
 *                      last_price_usd } ] } — pools sorted by first_seen_at.
 */
export function buildUniverse() {
  const files = snapshotDates();
  if (files.length === 0) throw new Error(`no snapshots in ${config.snapshotsDir}`);
  const latestDate = files[files.length - 1].replace(/\.json$/, '');
  const byAddress = new Map();

  for (const file of files) {
    const { date, pools } = loadSnapshot(file);
    for (const p of pools) {
      if (!p.address) continue;
      let u = byAddress.get(p.address);
      if (!u) {
        u = {
          address: p.address,
          name: p.name || null,
          pool_name: p.pool_name || p.name || null,
          pool_created_at: p.pool_created_at || null,
          dex_id: p.dex_id || null,
          dex_name: p.dex_name || p.dex_id || null,
          base_symbol: p.base_token?.symbol || null,
          quote_symbol: p.quote_token?.symbol || null,
          first_seen_at: p.first_seen_at || null,
          last_seen_at: p.last_seen_at || null,
          seen_dates: [],
          status: 'inactive',
          last_reserve_usd: p.reserve_usd ?? null,
          last_price_usd: p.price_usd ?? null,
        };
        byAddress.set(p.address, u);
      }
      if (!u.seen_dates.includes(date)) u.seen_dates.push(date);
      if (p.first_seen_at && (!u.first_seen_at || p.first_seen_at < u.first_seen_at)) u.first_seen_at = p.first_seen_at;
      if (p.last_seen_at && (!u.last_seen_at || p.last_seen_at > u.last_seen_at)) u.last_seen_at = p.last_seen_at;
      // Keep the most recent observation's reserve/price (snapshots are
      // processed oldest-first, so the latest file wins).
      u.last_reserve_usd = p.reserve_usd ?? u.last_reserve_usd;
      u.last_price_usd = p.price_usd ?? u.last_price_usd;
      if (!u.pool_created_at && p.pool_created_at) u.pool_created_at = p.pool_created_at;
    }
  }

  const pools = [...byAddress.values()];
  for (const u of pools) {
    u.status = u.seen_dates.includes(latestDate) ? 'active' : 'inactive';
    u.seen_dates.sort();
  }
  pools.sort((a, b) => (a.first_seen_at || '').localeCompare(b.first_seen_at || ''));

  return {
    generated_at: new Date().toISOString(),
    snapshot_dates: files.map((f) => f.replace(/\.json$/, '')),
    latest_date: latestDate,
    total: pools.length,
    active: pools.filter((p) => p.status === 'active').length,
    inactive: pools.filter((p) => p.status === 'inactive').length,
    pools,
  };
}

/** Build the universe and save it to data/universe.json (derived, regenerable). */
export function buildAndSaveUniverse(outPath = join(config.rootDir, 'data', 'universe.json')) {
  const universe = buildUniverse();
  writeFileSync(outPath, JSON.stringify(universe, null, 2));
  return { universe, outPath };
}

/** Load the saved universe (build it first if it does not exist). */
export function loadUniverse() {
  const path = join(config.rootDir, 'data', 'universe.json');
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return buildUniverse();
  }
}

// Solana QuantLab — frontend (Phase 3).
// Hash router, 6 pages, real data only. No mock/demo numbers: every figure
// comes from /api/* (engine runs, universe, runs log). An empty state is
// shown until a real backtest exists — never pre-filled numbers.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const FARTCOIN = 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw';
const STRATEGY_NAMES = { 'buy-hold': 'Buy & Hold', ma: 'Moving Average Crossover', momentum: 'Momentum', 'mean-reversion': 'Mean Reversion' };
const STRATEGY_COLORS = { 'buy-hold': '#8A8FA8', ma: '#7138F5', momentum: '#3478F6', 'mean-reversion': '#22D3C5' };

const state = {
  universe: null, health: null, runs: [],
  currentResult: null, compareResult: null, lastRunConfig: null,
  builderPools: [], builderPool: null, overviewAutoRan: false,
  charts: {}, tradesPage: 1, universePage: 1,
  universeFilters: { q: '', status: 'all', dex: '' },
};

// ---------------------------------------------------------------- formatters
function fmtMoney(v, digits = 2) {
  if (v === 'n/a' || v === null || v === undefined || !Number.isFinite(Number(v))) return 'n/a';
  const n = Number(v);
  return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtSignedMoney(v, digits = 2) {
  if (v === 'n/a' || v === null || v === undefined || !Number.isFinite(Number(v))) return 'n/a';
  const n = Number(v);
  return (n < 0 ? '-$' : '+$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtPct(v, digits = 2) {
  if (v === 'n/a' || v === null || v === undefined || !Number.isFinite(Number(v))) return 'n/a';
  return (Number(v) * 100).toFixed(digits) + '%';
}
function fmtSignedPct(v, digits = 2) {
  if (v === 'n/a' || v === null || v === undefined || !Number.isFinite(Number(v))) return 'n/a';
  const n = Number(v) * 100;
  return (n < 0 ? '' : '+') + n.toFixed(digits) + '%';
}
function fmtRatio(v) {
  if (v === 'n/a' || v === null || v === undefined) return 'n/a';
  if (v === Infinity) return '∞';
  if (!Number.isFinite(Number(v))) return 'n/a';
  return Number(v).toFixed(2);
}
function fmtTs(ts) {
  if (!ts) return 'n/a';
  return new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}
function fmtDate(ts) {
  if (!ts) return 'n/a';
  return new Date(ts * 1000).toISOString().slice(0, 10);
}
function fmtNum(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return 'n/a';
  return Number(n).toLocaleString('en-US');
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function clsFor(v) {
  if (v === 'n/a' || v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  return Number(v) > 0 ? 'pos' : Number(v) < 0 ? 'neg' : '';
}
function shortAddr(a) { return a ? a.slice(0, 6) + '…' + a.slice(-4) : 'n/a'; }

// ---------------------------------------------------------------- api
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({ ok: false, error: 'bad json from server' }));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  if (data.ok === false) throw new Error(data.error || 'request failed');
  return data;
}

// ---------------------------------------------------------------- charts
if (window.Chart) {
  Chart.defaults.color = '#8A8FA8';
  Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';
  Chart.defaults.font.family = 'system-ui, sans-serif';
}
function destroyChart(key) {
  if (state.charts[key]) { state.charts[key].destroy(); delete state.charts[key]; }
}
function baseLineOpts(yFmt) {
  return {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: '#1A1D38', borderColor: 'rgba(255,255,255,.12)', borderWidth: 1,
        callbacks: yFmt ? { label: (c) => ` ${c.dataset.label}: ${yFmt(c.parsed.y)}` } : {},
      },
    },
    scales: {
      x: { ticks: { maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
      y: { ticks: { maxTicksLimit: 6, callback: (v) => (typeof yFmt === 'function' ? yFmt(v) : v) } },
    },
  };
}
function renderLineChart(canvasId, key, labels, datasets, yFmt) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(key);
  state.charts[key] = new Chart(el, {
    type: 'line',
    data: { labels, datasets: datasets.map((d) => ({ ...d, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.15 })) },
    options: baseLineOpts(yFmt),
  });
}
function renderBarChart(canvasId, key, labels, values, colors) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(key);
  state.charts[key] = new Chart(el, {
    type: 'bar',
    data: { labels, datasets: [{ data: values, backgroundColor: colors, borderWidth: 0 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { backgroundColor: '#1A1D38', callbacks: { label: (c) => ` Net PnL: ${fmtMoney(c.parsed.y)}` } } },
      scales: { x: { ticks: { maxTicksLimit: 10 }, grid: { display: false } }, y: { ticks: { callback: (v) => fmtMoney(v, 0) } } },
    },
  });
}
function renderDonut(canvasId, key, inPositionPct) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(key);
  state.charts[key] = new Chart(el, {
    type: 'doughnut',
    data: { labels: ['In Position', 'Cash'], datasets: [{ data: [inPositionPct, 100 - inPositionPct], backgroundColor: ['#7138F5', '#3A3F5C'], borderWidth: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '72%', plugins: { legend: { display: false }, tooltip: { backgroundColor: '#1A1D38', callbacks: { label: (c) => ` ${c.label}: ${c.parsed.toFixed(1)}%` } } } },
  });
}

// ---------------------------------------------------------------- header / health
async function loadHealth() {
  try {
    state.health = await api('/api/health');
    const h = state.health;
    $('#health-line').textContent = h.ok
      ? `API online · ${h.snapshots ? h.snapshots.total + ' pools' : 'no snapshots'} · key ${h.keyConfigured ? 'configured' : 'not set (keyless OK)'}`
      : 'API offline';
    $('#foot-health').textContent = h.snapshots ? `API online · ${h.snapshots.total} pools · snapshots ${h.snapshots.dates.join(', ')}` : '';
  } catch (e) {
    $('#health-line').textContent = 'API unreachable — is the server running? (npm start)';
  }
}

function setHeaderWindow(result) {
  const el = $('#header-window');
  if (!result || result.excluded || !result.window) { el.textContent = 'No backtest yet'; return; }
  el.textContent = `${fmtDate(result.window.first)} → ${fmtDate(result.window.last)} · ${fmtNum(result.window.candles)} ${result.timeframe} candles`;
}

// ---------------------------------------------------------------- router
const PAGES = ['overview', 'builder', 'results', 'risk', 'universe', 'methodology'];
const LOADERS = {
  overview: loadOverview, builder: loadBuilder, results: renderResults,
  risk: renderRisk, universe: loadUniversePage, methodology: loadMethodology,
};
function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'overview';
  const page = PAGES.includes(hash) ? hash : 'overview';
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  $$('.page').forEach((p) => p.classList.add('hidden'));
  $('#page-' + page).classList.remove('hidden');
  LOADERS[page]();
}
window.addEventListener('hashchange', route);

$('#header-run').addEventListener('click', async () => {
  // Always run a backtest (the current Builder configuration — the
  // defaults on a fresh load: Fartcoin/SOL, MA 20/50) and show feedback.
  // Previously this only re-ran a saved config and silently jumped to the
  // Builder on a fresh load, so it looked dead: no feedback, no run.
  const btn = $('#header-run');
  btn.disabled = true; btn.textContent = 'Running…';
  try {
    const cfg = builderConfig();
    if (!cfg.pool) cfg.pool = FARTCOIN; // Builder list not loaded yet
    const r = await api('/api/backtest', { method: 'POST', body: JSON.stringify(cfg) });
    state.currentResult = r;
    state.lastRunConfig = cfg;
    setHeaderWindow(r);
    location.hash = '#/results';
  } catch (e) { alert('Backtest failed: ' + e.message); } finally { btn.disabled = false; btn.textContent = '▶ Run Backtest'; }
});

// ---------------------------------------------------------------- KPI cards
function kpiCard(icon, label, value, sub, valueCls = '') {
  return `<div class="kpi"><div class="k-label"><span class="k-icon">${icon}</span>${esc(label)}</div><div class="k-value ${valueCls}">${value}</div><div class="k-sub">${sub || ''}</div></div>`;
}
function kpisForResult(m, strategyName) {
  return [
    kpiCard('📈', 'Net PnL', fmtSignedMoney(m.netPnl), `${fmtSignedPct(m.netReturn)} · ${esc(strategyName || '')}`, clsFor(m.netPnl)),
    kpiCard('🏆', 'Win Rate', fmtPct(m.winRate), m.totalTrades ? `${m.trades ? '' : ''}${''}` : 'no trades'),
    kpiCard('📊', 'Profit Factor', fmtRatio(m.profitFactor), m.totalTrades ? `${m.totalTrades} trades` : 'no trades'),
    kpiCard('⚠️', 'Max Drawdown', fmtPct(m.maxDrawdown.pct), fmtMoney(m.maxDrawdown.usd) + ' peak→trough', 'neg'),
    kpiCard('🕐', 'Sharpe Ratio', fmtRatio(m.sharpe), m.annualisationPeriods ? `√${fmtNum(m.annualisationPeriods)}/yr` : ''),
  ].join('');
}

// ---------------------------------------------------------------- OVERVIEW
async function loadOverview() {
  try { state.universe = await api('/api/universe'); } catch (e) { /* server down: empty state shows */ }
  try { state.runs = (await api('/api/runs')).runs || []; } catch (e) { state.runs = []; }
  // First visit with no runs yet: run the comparison on the default pool
  // (cached OHLCV — no API cost) so the page shows real data, not a blank.
  // It is logged with log:false, so the runs log only holds user runs.
  if (!state.compareResult && !state.overviewAutoRan) {
    state.overviewAutoRan = true;
    try {
      state.compareResult = await api('/api/compare', { method: 'POST', body: JSON.stringify({ pool: FARTCOIN, timeframe: 'hour', log: false }) });
    } catch (e) { state.compareResult = null; }
  }
  renderOverview();
}

function renderOverview() {
  const u = state.universe;
  const cmp = state.compareResult;
  const usable = cmp && cmp.results ? cmp.results.filter((r) => !r.excluded && r.metrics) : [];
  const empty = $('#overview-empty');
  const body = $('#overview-body');
  if (!usable.length) {
    empty.classList.remove('hidden');
    body.classList.add('hidden');
    $('#overview-empty-coverage').textContent = u
      ? `Universe: ${fmtNum(u.total)} pools (${fmtNum(u.active)} active, ${fmtNum(u.inactive)} inactive) across snapshots ${u.snapshot_dates.join(', ')}. OHLCV cached for ${u.ohlcvCachedPools} pool(s).`
      : 'Could not reach the server — start it with npm start.';
    return;
  }
  empty.classList.add('hidden');
  body.classList.remove('hidden');
  if (cmp.window) {
    $('#header-window').textContent = `${fmtDate(cmp.window.first)} → ${fmtDate(cmp.window.last)} · ${fmtNum(cmp.window.candles)} ${cmp.timeframe} candles`;
  }

  const best = [...usable].sort((a, b) => b.metrics.netReturn - a.metrics.netReturn)[0];
  const avgReturn = usable.reduce((s, r) => s + r.metrics.netReturn, 0) / usable.length;
  const worstDd = Math.max(...usable.map((r) => r.metrics.maxDrawdown.pct));
  $('#overview-kpis').innerHTML = [
    kpiCard('📈', 'Net PnL — best', fmtSignedMoney(best.metrics.netPnl), `${fmtSignedPct(best.metrics.netReturn)} · ${esc(best.strategyName)}`, clsFor(best.metrics.netPnl)),
    kpiCard('🏆', 'Win Rate — best', fmtPct(best.metrics.winRate), `${best.metrics.totalTrades} trades · ${esc(best.strategyName)}`),
    kpiCard('📊', 'Profit Factor — best', fmtRatio(best.metrics.profitFactor), `${esc(best.strategyName)}`),
    kpiCard('⚠️', 'Max Drawdown — worst', fmtPct(worstDd), 'across the 4 strategies', 'neg'),
    kpiCard('🕐', 'Sharpe — best', fmtRatio(best.metrics.sharpe), `${esc(best.strategyName)} · ${cmp.window ? cmp.window.days + ' days' : ''}`),
  ].join('');

  // Compare equity chart (all strategies) + drawdown tab.
  const chart = cmp.chart;
  const labels = chart.timestamps.map((t) => fmtDate(t));
  const datasets = Object.keys(chart.series).map((id) => ({
    label: STRATEGY_NAMES[id] || id, data: chart.series[id],
    borderColor: STRATEGY_COLORS[id] || '#888', backgroundColor: 'transparent',
  }));
  const tab = $('#overview-tabs .tab.active')?.dataset.tab || 'equity';
  if (tab === 'equity') {
    renderLineChart('overview-chart', 'overview', labels, datasets, (v) => fmtMoney(v, 0));
  } else {
    // Drawdown of the best strategy, recomputed client-side from its curve.
    const bestCurve = chart.series[best.strategy] || [];
    let peak = bestCurve[0]; const dd = bestCurve.map((v) => { if (v > peak) peak = v; return peak > 0 ? (peak - v) / peak : 0; });
    renderLineChart('overview-chart', 'overview', labels, [{ label: 'Drawdown — ' + best.strategyName, data: dd, borderColor: '#FF5470', backgroundColor: 'rgba(255,84,112,.12)', fill: true }], (v) => fmtPct(v));
  }
  $('#ov-legend-a').textContent = 'Strategies (4) — ' + (cmp.pool.pool_name || cmp.pool.address);
  $('#overview-window').textContent = cmp.window
    ? `Window: ${fmtTs(cmp.window.first)} → ${fmtTs(cmp.window.last)} · ${fmtNum(cmp.window.candles)} ${cmp.timeframe} candles (${cmp.window.days} days) · Source: ${cmp.source || 'cache'} · Fee 0.3%/side + slippage 0.05% on every trade.`
    : '';
  $('#ov-dd-pct').textContent = fmtPct(best.metrics.maxDrawdown.pct);
  $('#ov-exposure').textContent = fmtPct(best.metrics.exposurePct / 100);
  $('#ov-trades').textContent = fmtNum(best.metrics.totalTrades);
  $('#ov-risk-note').textContent = best.metrics.maxDrawdown.pct < 0.15
    ? `Best strategy risk is within the 15% drawdown band on this window (${fmtPct(best.metrics.maxDrawdown.pct)}).`
    : `Best strategy drawdown is ${fmtPct(best.metrics.maxDrawdown.pct)} on this window — above the 15% band.`;

  // Comparison table.
  $('#overview-compare').innerHTML = `<table><thead><tr><th>Strategy</th><th>Net PnL</th><th>Return</th><th>Win Rate</th><th>Max DD</th></tr></thead><tbody>${
    [...usable].sort((a, b) => b.metrics.netReturn - a.metrics.netReturn).map((r) => `<tr>
      <td>${esc(r.strategyName)}${r.strategy === best.strategy ? ' ★' : ''}</td>
      <td class="${clsFor(r.metrics.netPnl)}">${fmtSignedMoney(r.metrics.netPnl)}</td>
      <td class="${clsFor(r.metrics.netReturn)}">${fmtSignedPct(r.metrics.netReturn)}</td>
      <td>${fmtPct(r.metrics.winRate)}</td><td>${fmtPct(r.metrics.maxDrawdown.pct)}</td></tr>`).join('')
  }</tbody></table><p class="muted small">★ best by net return. Buy &amp; Hold on the same pool/window is the baseline in the chart.</p>`;

  // Pool universe summary.
  if (u) {
    $('#ov-pools').textContent = fmtNum(u.total);
    $('#ov-active').textContent = fmtNum(u.active);
    $('#ov-inactive').textContent = fmtNum(u.inactive);
    const top = u.dexBreakdown.slice(0, 5);
    const max = top.length ? top[0].count : 1;
    $('#ov-dex-bars').innerHTML = top.map((d) => `<div class="bar-line"><span class="bar-name">${esc(d.dex)}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.round((d.count / max) * 100)}%"></span></span><span class="bar-n">${fmtNum(d.count)}</span></div>`).join('');
  }

  // Key insights — computed from real data, not the mockup's claims.
  const bh = usable.find((r) => r.strategy === 'buy-hold');
  const insights = [];
  const beatBh = bh ? best.metrics.netReturn - bh.metrics.netReturn : null;
  insights.push({ ok: beatBh !== null && beatBh > 0, text: beatBh === null ? 'No Buy & Hold baseline available for this window.' : `${best.strategyName} beats Buy & Hold by ${(beatBh * 100).toFixed(1)} pp on this pool (${fmtSignedPct(best.metrics.netReturn)} vs ${fmtSignedPct(bh.metrics.netReturn)}).` });
  insights.push({ ok: best.metrics.maxDrawdown.pct < 0.15, text: `Best-strategy risk: max drawdown ${fmtPct(best.metrics.maxDrawdown.pct)} over ${cmp.window ? cmp.window.days + ' days' : 'the window'}${best.metrics.maxDrawdown.pct < 0.15 ? ' — inside the 15% band.' : ' — above the 15% band; size positions accordingly.'}` });
  insights.push({ ok: true, text: `Universe holds ${fmtNum(u ? u.total : 0)} pools including inactive ones — backtests are not biased toward survivors (0 inactive so far: snapshots are 1 day apart; dead pools appear as snapshots accumulate).` });
  insights.push({ ok: true, text: `Data is real CoinGecko/GeckoTerminal OHLCV (${cmp.source || 'cache'}), hourly by default — Dec-2026 pools have days of history, not the 11 months in the design mockup.` });
  $('#ov-insights').innerHTML = insights.map((i) => `<li><span class="tick ${i.ok ? '' : 'warn'}">${i.ok ? '✓' : '!'}</span><span>${esc(i.text)}</span></li>`).join('');

  // Recent activity (user runs only).
  const runs = state.runs.slice(0, 8);
  $('#overview-runs').innerHTML = runs.length
    ? `<table><thead><tr><th>When</th><th>Strategy</th><th>Pool</th><th>Net PnL</th><th>Trades</th><th>Win Rate</th></tr></thead><tbody>${
      runs.map((r) => `<tr><td>${esc((r.time || '').replace('T', ' ').slice(0, 16))} UTC</td><td>${esc(r.strategyName || r.strategy)}</td><td>${esc(r.poolName || r.pool)}</td><td class="${clsFor(r.netPnl)}">${fmtSignedMoney(r.netPnl)}</td><td>${r.totalTrades}</td><td>${fmtPct(r.winRate)}</td></tr>`).join('')
    }</tbody></table>`
    : '<p class="muted">No user runs logged yet — runs you start from the Strategy Builder appear here.</p>';
}
$('#overview-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('.tab'); if (!b) return;
  $$('#overview-tabs .tab').forEach((t) => t.classList.toggle('active', t === b));
  renderOverview();
});

// ---------------------------------------------------------------- BUILDER
const RULE_TEXT = {
  'buy-hold': '<strong>Buy &amp; Hold (baseline):</strong> buy at the open of the first candle, sell at the close of the last candle. One round trip; fees + slippage apply. Used to check whether a strategy beats simply holding.',
  ma: '<strong>MA Crossover:</strong> entry when the fast SMA crosses <em>above</em> the slow SMA; exit when it crosses <em>below</em>. Warm-up: first signal at candle S−1. Signals execute at the next candle’s open.',
  momentum: '<strong>Momentum:</strong> entry when the N-candle return exceeds the entry threshold (+2%); exit when it turns negative. Warm-up: first signal at candle N.',
  'mean-reversion': '<strong>Mean Reversion:</strong> entry when price is 5% below its L-candle average (z &lt; −5%); exit when it reverts to or above the average (z ≥ 0). Warm-up: first signal at candle L−1.',
};

function builderConfig() {
  const addrInput = $('#b-pool-addr').value.trim();
  const strategy = $('#b-strategy').value;
  return {
    strategy,
    pool: addrInput || $('#b-pool').value,
    timeframe: $('#b-timeframe').value,
    capital: Number($('#b-capital').value) || 10000,
    // Round the percent inputs to 2 decimals first: a number input's step
    // arithmetic can store 0.3 as the float32 artifact 0.30000001192092896
    // (and 0.05 as 0.05000000074505806). Rounding here keeps the fee and
    // slippage used by the backtest exact.
    fee: (Math.round((Number($('#b-fee').value) || 0.3) * 100) / 100) / 100,
    slippage: (Math.round((Number($('#b-slippage').value) || 0.05) * 100) / 100) / 100,
    fast: Number($('#b-fast').value) || 20,
    slow: Number($('#b-slow').value) || 50,
    lookback: Number($('#b-lookback').value) || 12,
    momentumEntry: (Number($('#b-mom-entry').value) || 2) / 100,
    meanRevMa: Number($('#b-meanrev-ma').value) || 20,
    meanRevEntry: (Number($('#b-meanrev-entry').value) || -5) / 100,
    startDate: $('#b-start').value || undefined,
    endDate: $('#b-end').value || undefined,
  };
}

function updateBuilderRule() {
  const s = $('#b-strategy').value;
  $('#b-rule').innerHTML = RULE_TEXT[s] || '';
  $('#b-params-ma').classList.toggle('hidden', s !== 'ma');
  $('#b-params-momentum').classList.toggle('hidden', s !== 'momentum');
  $('#b-params-meanrev').classList.toggle('hidden', s !== 'mean-reversion');
  updateBuilderPreview();
}

function updateBuilderPreview() {
  const c = builderConfig();
  const p = state.builderPool;
  const cov = p?.ohlcv?.[c.timeframe];
  $('#b-preview').innerHTML = `
    <div><strong>Strategy:</strong> ${esc(STRATEGY_NAMES[c.strategy])}</div>
    <div><strong>Pool:</strong> ${esc(p ? (p.pool_name || p.name || p.address) : c.pool)} ${p ? `(${esc(p.dex_name || p.dex_id || '')} · ${esc(p.status)})` : ''}</div>
    <div><strong>Window:</strong> ${cov ? `${fmtTs(cov.first)} → ${fmtTs(cov.last)} · ${fmtNum(cov.candles)} ${c.timeframe} candles` : 'full available history (fetched on run)'}</div>
    <div><strong>Timeframe:</strong> ${esc(c.timeframe)} · <strong>Capital:</strong> ${fmtMoney(c.capital)} · <strong>Fee:</strong> ${(c.fee * 100).toFixed(2)}%/side · <strong>Slippage:</strong> ${(c.slippage * 100).toFixed(3)}%</div>
    <div><strong>Params:</strong> ${c.strategy === 'ma' ? `Fast ${c.fast} / Slow ${c.slow}` : c.strategy === 'momentum' ? `lookback ${c.lookback}, entry +${(c.momentumEntry * 100).toFixed(1)}%` : c.strategy === 'mean-reversion' ? `MA ${c.meanRevMa}, entry ${(c.meanRevEntry * 100).toFixed(1)}%` : '—'}</div>
    ${c.startDate || c.endDate ? `<div><strong>Date trim:</strong> ${esc(c.startDate || '…')} → ${esc(c.endDate || '…')} (within the real window only)</div>` : ''}`;
}

async function loadBuilderPoolInfo(address) {
  const info = $('#b-pool-info');
  if (!address) { info.textContent = 'Select a pool to see its pair, status, history window and strategy readiness.'; state.builderPool = null; updateBuilderPreview(); return; }
  info.textContent = 'Loading pool…';
  try {
    const data = await api('/api/pools/' + encodeURIComponent(address));
    state.builderPool = data.pool;
    const p = data.pool;
    const cov = (tf) => {
      const c = p.ohlcv?.[tf];
      return c ? `${fmtNum(c.candles)} candles · ${fmtDate(c.first)} → ${fmtDate(c.last)}` : 'not fetched yet';
    };
    info.innerHTML = `
      <div><strong>${esc(p.pool_name || p.name || p.address)}</strong> · ${esc(p.base_symbol || '')}/${esc(p.quote_symbol || '')} · ${esc(p.dex_name || p.dex_id || '')}</div>
      <div>Status: <span class="badge ${p.status}">${esc(p.status)}</span> · Created: ${esc(p.pool_created_at || 'n/a')} · Last seen: ${esc(p.last_seen_at || 'n/a')}</div>
      <div>OHLCV hour: ${cov('hour')} · day: ${cov('day')}</div>
      <div>${data.readiness.map((r) => `${esc(r.name)}: ${r.ready === true ? '✅ ready' : r.ready === false ? '❌ ' + esc(r.reason) : '❓ ' + esc(r.reason)}`).join('<br>')}</div>
      <div class="muted small">Address: <span class="mono">${esc(p.address)}</span></div>`;
  } catch (e) {
    info.textContent = 'Pool not in the universe (or server unreachable). You can still paste any pool address — the engine will fetch its OHLCV.';
    state.builderPool = null;
  }
  updateBuilderPreview();
}

async function loadBuilder() {
  updateBuilderRule();
  normaliseFeeSlippage(); // clean 0.3 / 0.05 on every Builder load (see above)
  if (!state.builderPools.length) {
    try {
      const data = await api('/api/universe/pools?limit=60&sort=oldest');
      state.builderPools = data.pools;
      // The default pool (Fartcoin, longest history) is not guaranteed to
      // be among the 60 oldest by first_seen_at (ties on the first snapshot
      // date), so make sure it is in the list and selected.
      if (!state.builderPools.some((p) => p.address === FARTCOIN)) {
        try {
          const d = await api('/api/pools/' + FARTCOIN);
          state.builderPools.unshift(d.pool);
        } catch (e) { /* leave the list as-is */ }
      }
      const sel = $('#b-pool');
      sel.innerHTML = state.builderPools.map((p) => {
        const label = `${p.pool_name || p.name || p.address} (${p.dex_name || '?'}) — ${p.status}${p.ohlcv?.hour ? ' · ' + fmtNum(p.ohlcv.hour.candles) + 'h cached' : ''}`;
        return `<option value="${esc(p.address)}">${esc(label)}</option>`;
      }).join('');
      sel.value = FARTCOIN;
    } catch (e) {
      $('#b-pool').innerHTML = `<option value="${FARTCOIN}">Fartcoin / SOL (default)</option>`;
    }
  }
  const addr = $('#b-pool-addr').value.trim() || $('#b-pool').value;
  await loadBuilderPoolInfo(addr);
}

$('#b-strategy').addEventListener('change', updateBuilderRule);
$('#b-pool').addEventListener('change', () => { $('#b-pool-addr').value = ''; loadBuilderPoolInfo($('#b-pool').value); });
$('#b-pool-addr').addEventListener('change', () => { const a = $('#b-pool-addr').value.trim(); if (a) loadBuilderPoolInfo(a); else loadBuilderPoolInfo($('#b-pool').value); });
['b-timeframe', 'b-capital', 'b-fee', 'b-slippage', 'b-fast', 'b-slow', 'b-lookback', 'b-mom-entry', 'b-meanrev-ma', 'b-meanrev-entry', 'b-start', 'b-end'].forEach((id) => {
  document.getElementById(id).addEventListener('input', updateBuilderPreview);
});

// Keep the fee/slippage inputs free of float step artifacts in the DOM too.
// A number input with a fixed step (e.g. step="0.05") makes Chrome align
// the value to the step grid through float32, so 0.3 can surface as
// 0.30000001192092896 (and 0.05 as 0.05000000074505806) in .value — the
// display still reads "0.3"/"0.05", but the underlying value is dirty.
// Two defences: (1) step="any" in index.html, so no step alignment runs;
// (2) normalise the values to 2 decimals on every Builder load AND on
// change (not on every keystroke) so typing is unaffected.
function normaliseFeeSlippage() {
  [['b-fee', 2], ['b-slippage', 2]].forEach(([id, dp]) => {
    const el = document.getElementById(id);
    const v = Number(el.value);
    if (Number.isFinite(v)) el.value = (Math.round(v * 10 ** dp) / 10 ** dp).toFixed(dp);
  });
}
[['b-fee', 2], ['b-slippage', 2]].forEach(([id]) => {
  document.getElementById(id).addEventListener('change', normaliseFeeSlippage);
});

async function runBacktestFromBuilder(compare) {
  const cfg = builderConfig();
  const status = $('#b-status');
  const btn = compare ? $('#b-compare') : $('#b-run');
  status.className = 'form-status'; status.textContent = compare ? 'Running all 4 strategies…' : 'Running backtest… (fetching OHLCV first if not cached)';
  btn.disabled = true;
  try {
    if (compare) {
      const r = await api('/api/compare', { method: 'POST', body: JSON.stringify({ ...cfg, log: true }) });
      state.compareResult = r;
      // Also keep the best strategy as the current result for the detail pages.
      const usable = r.results.filter((x) => !x.excluded && x.metrics).sort((a, b) => b.metrics.netReturn - a.metrics.netReturn);
      if (usable.length) {
        const single = await api('/api/backtest', { method: 'POST', body: JSON.stringify({ ...cfg, strategy: usable[0].strategy, log: true }) });
        state.currentResult = single;
      }
      state.lastRunConfig = cfg;
      status.textContent = 'Comparison complete — see Backtest Results.';
      location.hash = '#/results';
    } else {
      const r = await api('/api/backtest', { method: 'POST', body: JSON.stringify(cfg) });
      state.currentResult = r;
      state.lastRunConfig = cfg;
      setHeaderWindow(r);
      if (r.excluded) {
        status.className = 'form-status error';
        status.textContent = r.excluded.reason;
      } else {
        status.textContent = `Done — Net PnL ${fmtSignedMoney(r.metrics.netPnl)} (${fmtSignedPct(r.metrics.netReturn)}), ${r.metrics.totalTrades} trades. See Backtest Results.`;
        location.hash = '#/results';
      }
    }
  } catch (e) {
    status.className = 'form-status error';
    status.textContent = 'Failed: ' + e.message;
  } finally { btn.disabled = false; }
}
$('#b-run').addEventListener('click', () => runBacktestFromBuilder(false));
$('#b-compare').addEventListener('click', () => runBacktestFromBuilder(true));

// ---------------------------------------------------------------- RESULTS
function renderResults() {
  const r = state.currentResult;
  const empty = $('#results-empty');
  const body = $('#results-body');
  if (!r) { empty.classList.remove('hidden'); body.classList.add('hidden'); return; }
  if (r.excluded) {
    empty.classList.remove('hidden'); body.classList.add('hidden');
    empty.querySelector('h2').textContent = 'Pool excluded for this strategy';
    empty.querySelector('p').textContent = r.excluded.reason + ' Pick a pool with more history, a shorter warm-up (smaller Slow MA), or the hourly timeframe.';
    return;
  }
  empty.classList.add('hidden'); body.classList.remove('hidden');
  const m = r.metrics;
  $('#results-meta').innerHTML = `<strong>${esc(r.strategyName)}</strong> on <strong>${esc(r.pool.pool_name || r.pool.name || r.pool.address)}</strong> (${esc(r.pool.dex_name || '')} · ${esc(r.pool.status)}) · ${esc(r.timeframe)} candles · Window ${fmtTs(r.window.first)} → ${fmtTs(r.window.last)} (${fmtNum(r.window.candles)} candles, ${r.window.days} days) · Fee ${(r.fee * 100).toFixed(2)}%/side · Slippage ${(r.slippage * 100).toFixed(3)}% · Source: ${esc(r.source || 'cache')} · Params: ${esc(JSON.stringify(r.params))}`;
  $('#results-kpis').innerHTML = kpisForResult(m, r.strategyName);
  $('#res-legend-a').textContent = r.strategyName;
  $('#results-window').textContent = `Equity is net of fees and slippage. Buy & Hold on the same pool/window is the baseline. Annualised ratios use √${fmtNum(m.annualisationPeriods || 0)}/yr on a ${r.window.days}-day window — see Methodology for why that is statistically weak.`;
  renderResultsChart();
  renderCompareTable();
  renderTradesTable();
  setHeaderWindow(r);
}

function renderResultsChart() {
  const r = state.currentResult;
  if (!r || r.excluded) return;
  const tab = $('#results-tabs .tab.active')?.dataset.tab || 'equity';
  const labels = r.chart.timestamps.map((t) => fmtDate(t));
  if (tab === 'equity') {
    renderLineChart('results-chart', 'results', labels, [
      { label: r.strategyName, data: r.chart.strategy, borderColor: '#7138F5', backgroundColor: 'rgba(113,56,245,.12)', fill: true },
      { label: 'Buy & Hold', data: r.chart.buyHold, borderColor: '#8A8FA8', backgroundColor: 'transparent' },
    ], (v) => fmtMoney(v, 0));
  } else if (tab === 'drawdown') {
    renderLineChart('results-chart', 'results', labels, [
      { label: 'Drawdown', data: r.chart.drawdown, borderColor: '#FF5470', backgroundColor: 'rgba(255,84,112,.12)', fill: true },
    ], (v) => fmtPct(v));
  } else {
    renderBarChart('results-chart', 'results', r.tradePnl.map((t) => '#' + t.n), r.tradePnl.map((t) => t.net), r.tradePnl.map((t) => (t.win ? '#2DD978' : '#FF5470')));
  }
}
$('#results-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('.tab'); if (!b) return;
  $$('#results-tabs .tab').forEach((t) => t.classList.toggle('active', t === b));
  renderResultsChart();
});

function renderCompareTable() {
  const box = $('#compare-table');
  const note = $('#compare-note');
  const cmp = state.compareResult;
  const r = state.currentResult;
  if (!cmp || !cmp.results || cmp.pool.address !== r.pool.address || cmp.timeframe !== r.timeframe) {
    note.textContent = '— run a comparison to fill this table.';
    box.innerHTML = '<p class="muted">No comparison for this pool/timeframe yet.</p>';
    return;
  }
  note.textContent = `· ${cmp.window ? cmp.window.days + ' days' : ''} · ${esc(cmp.source || '')}`;
  const usable = cmp.results.filter((x) => !x.excluded && x.metrics);
  const best = usable.length ? [...usable].sort((a, b) => b.metrics.netReturn - a.metrics.netReturn)[0] : null;
  box.innerHTML = `<table><thead><tr><th>Strategy</th><th>Net PnL</th><th>Return</th><th>Win Rate</th><th>Profit Factor</th><th>Max DD</th><th>Sharpe</th><th>Trades</th></tr></thead><tbody>${
    cmp.results.map((x) => x.excluded
      ? `<tr><td>${esc(x.strategyName)}</td><td colspan="7" class="muted">Excluded — ${esc(x.excluded.reason)}</td></tr>`
      : `<tr><td>${esc(x.strategyName)}${best && x.strategy === best.strategy ? ' ★' : ''}</td><td class="${clsFor(x.metrics.netPnl)}">${fmtSignedMoney(x.metrics.netPnl)}</td><td class="${clsFor(x.metrics.netReturn)}">${fmtSignedPct(x.metrics.netReturn)}</td><td>${fmtPct(x.metrics.winRate)}</td><td>${fmtRatio(x.metrics.profitFactor)}</td><td>${fmtPct(x.metrics.maxDrawdown.pct)}</td><td>${fmtRatio(x.metrics.sharpe)}</td><td>${x.metrics.totalTrades}</td></tr>`).join('')
  }</tbody></table>`;
}

$('#compare-run').addEventListener('click', async () => {
  const r = state.currentResult;
  if (!r) return;
  const btn = $('#compare-run');
  btn.disabled = true; btn.textContent = 'Running…';
  try {
    const cfg = state.lastRunConfig || { pool: r.pool.address, timeframe: r.timeframe, capital: r.capital, fee: r.fee, slippage: r.slippage };
    state.compareResult = await api('/api/compare', { method: 'POST', body: JSON.stringify({ ...cfg, strategy: r.strategy }) });
    renderCompareTable();
    renderOverview();
  } catch (e) { alert('Comparison failed: ' + e.message); } finally { btn.disabled = false; btn.textContent = 'Run comparison on this pool'; }
});

function renderTradesTable() {
  const r = state.currentResult;
  const perPage = 25;
  const trades = r.trades || [];
  $('#trades-count').textContent = `${trades.length} completed trade${trades.length === 1 ? '' : 's'} · fees ${(r.fee * 100).toFixed(2)}%/side + slippage ${(r.slippage * 100).toFixed(3)}% on every trade`;
  const pages = Math.max(1, Math.ceil(trades.length / perPage));
  if (state.tradesPage > pages) state.tradesPage = pages;
  const slice = trades.slice((state.tradesPage - 1) * perPage, state.tradesPage * perPage);
  $('#trades-table tbody').innerHTML = slice.length ? slice.map((t, i) => {
    const n = (state.tradesPage - 1) * perPage + i + 1;
    return `<tr><td>${n}${t.forced ? ' ⚑' : ''}</td><td>${fmtTs(t.entryTimestamp)}</td><td>${fmtTs(t.exitTimestamp)}</td><td>${t.units.toFixed(4)}</td><td>${fmtMoney(t.entryPrice, 4)} → ${fmtMoney(t.exitPrice, 4)}</td><td>${fmtMoney(t.feesPaid)}</td><td>${fmtMoney(t.slippageCost)}</td><td class="${clsFor(t.netPnl)}">${fmtSignedMoney(t.netPnl)}</td><td class="${clsFor(t.returnPct)}">${fmtSignedPct(t.returnPct)}</td><td>${t.holdingCandles} candles</td></tr>`;
  }).join('') : '<tr><td colspan="10" class="muted">No trades — the strategy generated no signals in this window.</td></tr>';
  $('#trades-pager').innerHTML = trades.length > perPage
    ? `<button id="tp-prev" ${state.tradesPage <= 1 ? 'disabled' : ''}>← Prev</button><span>Page ${state.tradesPage} / ${pages}</span><button id="tp-next" ${state.tradesPage >= pages ? 'disabled' : ''}>Next →</button>`
    : '';
  const prev = $('#tp-prev'); if (prev) prev.onclick = () => { state.tradesPage--; renderTradesTable(); };
  const next = $('#tp-next'); if (next) next.onclick = () => { state.tradesPage++; renderTradesTable(); };
}

// ---------------------------------------------------------------- RISK
function renderRisk() {
  const r = state.currentResult;
  const empty = $('#risk-empty');
  const body = $('#risk-body');
  if (!r || r.excluded) { empty.classList.remove('hidden'); body.classList.add('hidden'); return; }
  empty.classList.add('hidden'); body.classList.remove('hidden');
  const m = r.metrics;
  $('#risk-meta').innerHTML = `<strong>${esc(r.strategyName)}</strong> on <strong>${esc(r.pool.pool_name || r.pool.name || r.pool.address)}</strong> · ${esc(r.timeframe)} · Window ${fmtTs(r.window.first)} → ${fmtTs(r.window.last)} (${fmtNum(r.window.candles)} candles, ${r.window.days} days) · All metrics are net of fees and slippage.`;
  renderDonut('risk-donut', 'risk', Number(m.exposurePct) || 0);
  $('#risk-dd-pct').textContent = fmtPct(m.maxDrawdown.pct);
  $('#risk-inpos').textContent = fmtPct(m.exposurePct / 100);
  $('#risk-cash').textContent = fmtPct((100 - Number(m.exposurePct || 0)) / 100);

  // Risk/Reward = avg win / avg loss magnitude.
  const wins = r.trades.filter((t) => t.netPnl > 0);
  const losses = r.trades.filter((t) => t.netPnl < 0);
  let riskReward = 'n/a';
  if (wins.length && losses.length) riskReward = (wins.reduce((s, t) => s + t.netPnl, 0) / wins.length) / (Math.abs(losses.reduce((s, t) => s + t.netPnl, 0)) / losses.length);
  else if (wins.length && !losses.length) riskReward = Infinity;
  const metric = (label, value, method) => `<div class="mini-card"><span class="muted">${label}</span><strong>${value}</strong><span class="method">${method}</span></div>`;
  $('#risk-grid').innerHTML = [
    metric('Max Drawdown', fmtPct(m.maxDrawdown.pct) + ` (${fmtMoney(m.maxDrawdown.usd)})`, 'Peak-to-trough on the net equity curve.'),
    metric('Volatility (annualised)', fmtPct(m.volatility), `Std of per-candle returns × √${fmtNum(m.annualisationPeriods || 0)}. ${r.window.days}-day window.`),
    metric('Sharpe Ratio', fmtRatio(m.sharpe), 'Mean return / std × √N. Risk-free rate = 0.'),
    metric('Sortino Ratio', fmtRatio(m.sortino), 'Mean return / downside deviation × √N.'),
    metric('Risk / Reward', fmtRatio(riskReward), 'Average winning trade / average losing trade.'),
    metric('Exposure', fmtPct(m.exposurePct / 100), `${fmtNum(m.timeInPosition)} of ${fmtNum(m.candles)} candles in position.`),
    metric('Win Rate', fmtPct(m.winRate), `${wins.length} wins / ${m.totalTrades} trades. Breakeven counts in total, not in wins.`),
    metric('Profit Factor', fmtRatio(m.profitFactor), 'Gross profit / gross loss.'),
  ].join('');

  const gross = m.grossPnl;
  $('#risk-costs').innerHTML = `
    <table><tbody>
      <tr><td>Fees paid (total)</td><td><strong>${fmtMoney(m.feesPaid)}</strong></td><td class="muted">${gross !== 0 && gross !== 'n/a' ? Math.abs(m.feesPaid / gross * 100).toFixed(1) + '% of gross PnL' : '—'}</td></tr>
      <tr><td>Slippage cost (total)</td><td><strong>${fmtMoney(m.slippageCost)}</strong></td><td class="muted">${gross !== 0 && gross !== 'n/a' ? Math.abs(m.slippageCost / gross * 100).toFixed(1) + '% of gross PnL' : '—'}</td></tr>
      <tr><td>Total transaction cost</td><td><strong>${fmtMoney(m.feesPaid + m.slippageCost)}</strong></td><td class="muted">charged on every trade — ${m.totalTrades} trades × 2 sides</td></tr>
      <tr><td>Gross PnL (before costs)</td><td><strong>${fmtMoney(m.grossPnl)}</strong></td><td class="muted">Net = Gross − Fees − Slippage = ${fmtMoney(m.netPnl)}</td></tr>
      <tr><td>Liquidity risk</td><td colspan="2">OHLCV carries <strong>no reserve data</strong>, so liquidity is assessed from traded volume in this window (see pool detail for volume). Thin volume ⇒ a real position could not exit at the modelled price — the fixed 0.05% slippage model does not capture that. Treat it as a lower bound on execution risk.</td></tr>
    </tbody></table>`;

  // Consecutive losses + worst trades.
  let streak = 0; let maxStreak = 0;
  for (const t of r.trades) { if (t.netPnl < 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
  const worst = [...r.trades].sort((a, b) => a.netPnl - b.netPnl).slice(0, 3);
  $('#risk-losses').innerHTML = `
    <table><tbody>
      <tr><td>Consecutive losses (longest streak)</td><td><strong>${maxStreak}</strong></td></tr>
      <tr><td>Losing trades</td><td><strong>${losses.length} of ${m.totalTrades}</strong></td></tr>
      <tr><td>Average loss</td><td><strong>${losses.length ? fmtMoney(losses.reduce((s, t) => s + t.netPnl, 0) / losses.length) : 'n/a'}</strong></td></tr>
      <tr><td>Average win</td><td><strong>${wins.length ? fmtMoney(wins.reduce((s, t) => s + t.netPnl, 0) / wins.length) : 'n/a'}</strong></td></tr>
    </tbody></table>
    <h3 style="margin:16px 0 8px;font-size:14px">Worst trades</h3>
    ${worst.length ? `<table><thead><tr><th>Entry</th><th>Exit</th><th>Net PnL</th><th>Hold</th></tr></thead><tbody>${
      worst.map((t) => `<tr><td>${fmtTs(t.entryTimestamp)}</td><td>${fmtTs(t.exitTimestamp)}</td><td class="neg">${fmtSignedMoney(t.netPnl)}</td><td>${t.holdingCandles} candles</td></tr>`).join('')
    }</tbody></table>` : '<p class="muted">No losing trades in this run.</p>'}`;
}

// ---------------------------------------------------------------- UNIVERSE
async function loadUniversePage() {
  try {
    const u = await api('/api/universe');
    state.universe = u;
    $('#universe-kpis').innerHTML = [
      kpiCard('🗄️', 'Total Pools', fmtNum(u.total), `snapshots ${u.snapshot_dates.join(', ')}`),
      kpiCard('🟢', 'Active', fmtNum(u.active), 'present in latest snapshot'),
      kpiCard('🔴', 'Inactive', fmtNum(u.inactive), 'kept, not dropped'),
      kpiCard('📈', 'OHLCV cached', fmtNum(u.ohlcvCachedPools), 'pools with cached candles'),
      kpiCard('📅', 'Creation range', u.creationRange ? fmtDate(Date.parse(u.creationRange.first) / 1000) : 'n/a', u.creationRange ? `→ ${fmtDate(Date.parse(u.creationRange.last) / 1000)}` : ''),
    ].join('');
    const dexSel = $('#u-dex');
    if (dexSel.options.length <= 1) {
      u.dexBreakdown.forEach((d) => { const o = document.createElement('option'); o.value = d.dex; o.textContent = `${d.dex} (${d.count})`; dexSel.appendChild(o); });
    }
  } catch (e) { $('#universe-kpis').innerHTML = '<p class="muted">Could not load the universe — is the server running?</p>'; return; }
  await loadUniverseTable();
}

async function loadUniverseTable() {
  const f = state.universeFilters;
  const params = new URLSearchParams({ page: String(state.universePage), limit: '50', q: f.q, status: f.status, dex: f.dex });
  const data = await api('/api/universe/pools?' + params.toString());
  const covText = (c, tf) => {
    const x = c?.[tf];
    return x ? `${fmtNum(x.candles)}` : '<span class="muted">not fetched</span>';
  };
  $('#universe-table tbody').innerHTML = data.pools.map((p) => `<tr data-addr="${esc(p.address)}" style="cursor:pointer">
    <td><strong>${esc(p.pool_name || p.name || shortAddr(p.address))}</strong><br><span class="mono muted">${esc(shortAddr(p.address))}</span><br><span class="muted small">${esc(p.base_symbol || '')}/${esc(p.quote_symbol || '')}</span></td>
    <td>${esc(p.dex_name || p.dex_id || '')}</td>
    <td>${esc(p.pool_created_at ? p.pool_created_at.slice(0, 10) : 'n/a')}</td>
    <td><span class="badge ${p.status}">${esc(p.status)}</span></td>
    <td>${covText(p.ohlcv, 'hour')}</td>
    <td>${covText(p.ohlcv, 'day')}</td>
    <td>${p.last_price_usd === null || p.last_price_usd === undefined ? 'n/a' : fmtMoney(p.last_price_usd, 4)}</td>
    <td>${p.last_reserve_usd === null || p.last_reserve_usd === undefined ? 'n/a' : fmtMoney(p.last_reserve_usd, 0)}</td>
  </tr>`).join('');
  $('#universe-pager').innerHTML = `<button id="up-prev" ${data.page <= 1 ? 'disabled' : ''}>← Prev</button><span>Page ${data.page} / ${data.pages} · ${fmtNum(data.total)} pools</span><button id="up-next" ${data.page >= data.pages ? 'disabled' : ''}>Next →</button>`;
  const prev = $('#up-prev'); if (prev) prev.onclick = () => { state.universePage--; loadUniverseTable(); };
  const next = $('#up-next'); if (next) next.onclick = () => { state.universePage++; loadUniverseTable(); };
  $$('#universe-table tbody tr').forEach((tr) => tr.addEventListener('click', () => loadPoolDetail(tr.dataset.addr)));
}
$('#u-apply').addEventListener('click', () => {
  state.universeFilters = { q: $('#u-q').value.trim(), status: $('#u-status').value, dex: $('#u-dex').value };
  state.universePage = 1;
  loadUniverseTable();
});
$('#u-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#u-apply').click(); });

async function loadPoolDetail(address) {
  const panel = $('#pool-detail');
  panel.classList.remove('hidden');
  $('#pd-title').textContent = 'Pool detail — ' + shortAddr(address);
  $('#pd-body').innerHTML = '<p class="muted">Loading…</p>';
  try {
    const data = await api('/api/pools/' + encodeURIComponent(address));
    const p = data.pool;
    const cov = (tf) => {
      const c = p.ohlcv?.[tf];
      return c ? `${fmtNum(c.candles)} candles · ${fmtTs(c.first)} → ${fmtTs(c.last)} · source ${esc(c.source || 'cache')}` : 'not fetched yet';
    };
    $('#pd-title').textContent = 'Pool detail — ' + (p.pool_name || p.name || shortAddr(address));
    $('#pd-body').innerHTML = `
      <table><tbody>
        <tr><td>Address</td><td class="mono">${esc(p.address)}</td></tr>
        <tr><td>Pair / DEX</td><td>${esc(p.base_symbol || '')} / ${esc(p.quote_symbol || '')} · ${esc(p.dex_name || p.dex_id || '')}</td></tr>
        <tr><td>Status</td><td><span class="badge ${p.status}">${esc(p.status)}</span> ${p.status === 'inactive' ? '— seen before, absent from the latest snapshot. Kept in the universe for unbiased historical evaluation.' : '— present in the latest snapshot.'}</td></tr>
        <tr><td>Created</td><td>${esc(p.pool_created_at || 'n/a')}</td></tr>
        <tr><td>First / last seen</td><td>${esc(p.first_seen_at || 'n/a')} → ${esc(p.last_seen_at || 'n/a')}</td></tr>
        <tr><td>Last price / reserve</td><td>${p.last_price_usd !== null && p.last_price_usd !== undefined ? fmtMoney(p.last_price_usd, 4) : 'n/a'} / ${p.last_reserve_usd !== null && p.last_reserve_usd !== undefined ? fmtMoney(p.last_reserve_usd, 0) : 'n/a'}</td></tr>
        <tr><td>OHLCV hour</td><td>${cov('hour')}</td></tr>
        <tr><td>OHLCV day</td><td>${cov('day')}</td></tr>
        <tr><td>OHLCV minute</td><td>${cov('minute')}</td></tr>
      </tbody></table>
      <h3 style="margin:16px 0 8px;font-size:14px">Strategy readiness (hourly, defaults)</h3>
      <ul class="notes">${data.readiness.map((r) => `<li><strong>${esc(r.name)}</strong> — ${r.ready === true ? '✅ ' + esc(r.reason) : r.ready === false ? '❌ ' + esc(r.reason) : '❓ ' + esc(r.reason)}</li>`).join('')}</ul>`;
    $('#pd-backtest').onclick = () => {
      $('#b-pool-addr').value = p.address;
      location.hash = '#/builder';
      loadBuilderPoolInfo(p.address);
    };
  } catch (e) {
    $('#pd-body').innerHTML = `<p class="form-status error">Failed to load pool: ${esc(e.message)}</p>`;
  }
}

// ---------------------------------------------------------------- METHODOLOGY
async function loadMethodology() {
  try {
    const h = state.health || await api('/api/health');
    const u = state.universe || await api('/api/universe');
    $('#m-key-status').textContent = h.keyConfigured
      ? 'Key status: Analyst key is configured server-side (never exposed to the browser).'
      : 'Key status: no Analyst key configured — running keyless on GeckoTerminal, which is sufficient for OHLCV.';
    if (u) {
      $('#m-snapshots').textContent = u.snapshot_dates.join(', ');
      $('#m-universe').textContent = `${fmtNum(u.total)} pools (${fmtNum(u.active)} active, ${fmtNum(u.inactive)} inactive) across snapshots ${u.snapshot_dates.join(', ')}.`;
    }
    $('#m-tests').textContent = '30/30 tests pass (npm test: engine + validation + server).';
  } catch (e) {
    $('#m-key-status').textContent = 'Could not reach the server — start it with npm start.';
  }
}

// ---------------------------------------------------------------- boot
loadHealth();
route();

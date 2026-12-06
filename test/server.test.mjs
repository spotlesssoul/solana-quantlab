// Static-file serving regression tests.
//
// Bug (6 Dec 2026, found on the Owner's Windows PC): sendStatic() guarded
// paths with `file.startsWith(PUBLIC + '/')`. On Windows, path.join()
// produces backslashes, so PUBLIC + '/' never matches a real file path and
// every static file except index.html (which had a special-case exception)
// returned 403. The dashboard therefore rendered as unstyled HTML with
// giant decorative SVGs and no JS — no pool data, no backtest UI.
// The guard now uses path.relative(), which is separator-independent.
// These tests lock that in, including a win32 simulation of the bug.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { relative, isAbsolute, win32 } from 'node:path';

// The guard predicate, exactly as in server.mjs sendStatic().
const isInsidePublic = (pub, file, pathmod) => {
  const rel = pathmod.relative(pub, file);
  return !(rel.startsWith('..') || pathmod.isAbsolute(rel));
};

test('guard: POSIX paths — file inside public/ is allowed, escape is blocked', () => {
  const pub = '/home/u/solana-quantlab/public';
  assert.equal(isInsidePublic(pub, '/home/u/solana-quantlab/public/styles.css', { relative, isAbsolute }), true);
  assert.equal(isInsidePublic(pub, '/home/u/solana-quantlab/public/vendor/chart.umd.min.js', { relative, isAbsolute }), true);
  assert.equal(isInsidePublic(pub, '/home/u/solana-quantlab/public/index.html', { relative, isAbsolute }), true);
  assert.equal(isInsidePublic(pub, '/home/u/solana-quantlab/server.mjs', { relative, isAbsolute }), false);
  assert.equal(isInsidePublic(pub, '/etc/passwd', { relative, isAbsolute }), false);
});

test('guard: Windows paths (win32) — styles.css inside public/ is allowed, server.mjs is blocked', () => {
  const pub = 'C:\\Users\\DELL\\solana-quantlab\\public';
  const css = 'C:\\Users\\DELL\\solana-quantlab\\public\\styles.css';
  const js = 'C:\\Users\\DELL\\solana-quantlab\\public\\app.js';
  const server = 'C:\\Users\\DELL\\solana-quantlab\\server.mjs';
  assert.equal(isInsidePublic(pub, css, win32), true);
  assert.equal(isInsidePublic(pub, js, win32), true);
  assert.equal(isInsidePublic(pub, server, win32), false);
  // The old guard is what broke Windows: a literal PUBLIC + '/' prefix
  // never matches a backslash path, so it rejected every static file.
  assert.equal(css.startsWith(pub + '/'), false, 'old guard rejects styles.css on Windows (the bug)');
  assert.equal(css.startsWith(pub + '\\'), true, 'backslash prefix matches on Windows');
});

// --- Live HTTP checks against a real server on a test port. ---

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;

let child;
async function startServer() {
  child = spawn('node', ['server.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Wait until /api/health answers.
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('test server did not start in 10s');
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('http: server serves index, css, js, vendor bundle; traversal is 403; health is ok', async (t) => {
  await startServer();
  t.after(() => child.kill());

  const get = async (p) => fetch(`${BASE}${p}`);

  const index = await get('/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(await index.text(), /Solana QuantLab/);

  const css = await get('/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.ok((await css.text()).length > 1000, 'stylesheet is non-empty');

  const js = await get('/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.ok((await js.text()).length > 1000, 'app bundle is non-empty');

  const vendor = await get('/vendor/chart.umd.min.js');
  assert.equal(vendor.status, 200);

  const traversal = await get('/..%2fserver.mjs');
  assert.equal(traversal.status, 403, 'path traversal is forbidden');

  const missing = await get('/does-not-exist.css');
  assert.equal(missing.status, 404);

  const health = await get('/api/health');
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.equal(body.snapshots.total, 1530);
});

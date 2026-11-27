// Load times as a player sees them: a first visit (empty cache) and a
// return visit (same profile, reloaded), on the local wire and on an
// emulated real connection. Reports the requests and bytes, when main.js
// starts (the module graph is in), when the menu shows, when the match
// warm-up is done and how long "create" takes to a running match. Real GPU
// (CLAUDE.md). --h2 1 puts an HTTP/2 front before the server, as Caddy is
// live (over HTTP/1.1 Chrome loads six files at a time from one host);
// --runs N makes N first visits, each in a fresh profile, and sums them up.
//   node tools/loadtime.mjs [--rtt 80] [--mbit 50] [--match 1] [--h2 1] [--runs 1] [--port N] [--url http://...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gpuLaunchOptions, loadChromium, options, startServer, stubPointerLock, waitForServer } from './gpubrowser.js';
import { startH2Front } from './h2front.js';

const opt = options({ rtt: '80', mbit: '50', match: '1', url: '', port: '', h2: '0', runs: '1' });
const PORT = Number(opt.port) || 3200 + Math.floor(Math.random() * 600);
const H2 = opt.h2 === '1' && !opt.url;
const chromium = loadChromium();
const server = opt.url ? null : startServer(PORT);
const front = H2 ? await startH2Front(PORT + 1, PORT) : null;
const URL_ = opt.url || (H2 ? `https://127.0.0.1:${PORT + 1}/` : `http://127.0.0.1:${PORT}/`);
let ctx;

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-load-'));
  ctx = await chromium.launchPersistentContext(profile, { ...gpuLaunchOptions(H2 ? ['--ignore-certificate-errors'] : []), viewport: { width: 1600, height: 900 } });
  await stubPointerLock(ctx);
  await ctx.addInitScript(() => {
    window.__gaps = [];
    let last = performance.now();
    const tick = (t) => { if (t - last > 100) window.__gaps.push(Math.round(t - last)); last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    // when main.js first reports to the boot loader: the module graph is in and ran
    let boot;
    Object.defineProperty(window, '__boot', { configurable: true, get: () => boot, set: (v) => {
      const say = v.say;
      v.say = (text) => { window.__mainAt ??= performance.now(); return say(text); };
      boot = v;
    } });
  });
  return async () => { await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); };
}

async function visit(label, throttle) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  if (throttle) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: Number(opt.rtt), downloadThroughput: Number(opt.mbit) * 125000, uploadThroughput: 20 * 125000 });
  const reqs = new Map();
  let bytes = 0, n = 0, n304 = 0, fromSw = 0;
  cdp.on('Network.responseReceived', (e) => { if (e.response.status === 304) n304++; if (e.response.fromServiceWorker) fromSw++; reqs.set(e.requestId, e.response.url); });
  cdp.on('Network.loadingFinished', (e) => { n++; bytes += e.encodedDataLength; });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const t0 = Date.now();
  await page.goto(URL_, { waitUntil: 'load' });
  const tLoad = Date.now() - t0;
  await page.waitForFunction(() => document.getElementById('boot')?.classList.contains('out') || !document.getElementById('boot'), null, { timeout: 180000, polling: 50 });
  const tMenu = Date.now() - t0;
  const tMain = Math.round(await page.evaluate(() => window.__mainAt ?? -1));
  // (a first visit's story pauses the warm-up: skipped, as most players do)
  await page.getByText('skip the story').click({ timeout: 1500 }).catch(() => {});
  const bootN = n, bootBytes = bytes;
  await page.waitForFunction(() => (window.__warm?.status?.().baked.length || 0) > 0, null, { timeout: 240000, polling: 100 }).catch(() => {});
  const tWarm = Date.now() - t0;
  const warm = await page.evaluate(() => window.__warm?.status?.().times);
  let tMatch = null;
  if (opt.match === '1') {
    await page.getByText('skip the story').click({ timeout: 1000 }).catch(() => {});
    const t1 = Date.now();
    await page.click('#create-btn');
    await page.waitForFunction(() => window.__game?.running && document.getElementById('match-loader')?.classList.contains('hidden') !== false, null, { timeout: 180000, polling: 50 }).catch(() => {});
    await page.waitForFunction(() => window.__game?.running, null, { timeout: 180000, polling: 50 });
    tMatch = Date.now() - t1;
    await page.waitForTimeout(3000);
    if (process.env.KEYS) {
      // the world material's programs: what tells them apart
      const keys = await page.evaluate(() => window.__game.renderer.info.programs.filter((p) => /beast-world/.test(p.cacheKey)).map((p) => p.cacheKey));
      const parts = keys.map((k) => k.split(','));
      for (const [i, k] of parts.entries()) console.log(`  world program ${i}: ` + k.map((v, j) => (parts.every((o) => o[j] === v) ? null : `${j}=${v}`)).filter(Boolean).join(' '));
    }
  }
  const gaps = await page.evaluate(() => window.__gaps);
  console.log(`\n== ${label}${throttle ? ` (${opt.rtt} ms RTT, ${opt.mbit} Mbit/s)` : ' (local wire)'}${H2 ? ' over HTTP/2' : ''}`);
  console.log(`  main.js running ${tMain} ms, page load ${tLoad} ms, menu shown ${tMenu} ms (${bootN} requests, ${(bootBytes / 1e6).toFixed(2)} MB on the wire), warm-up done ${tWarm} ms`);
  console.log(`  total ${n} requests (${n304} were 304, ${fromSw} via service worker), ${(bytes / 1e6).toFixed(2)} MB`);
  if (tMatch != null) console.log(`  create -> match running ${tMatch} ms`);
  console.log(`  warm-up steps: ${JSON.stringify(warm)}`);
  console.log(`  frame gaps >100 ms: ${gaps.length} (max ${Math.max(0, ...gaps)}): ${gaps.slice(0, 20).join(' ')}`);
  const big = [...reqs.values()].filter((u) => !/\.js$/.test(u)).length;
  if (process.env.URLS) console.log([...reqs.values()].join('\n'));
  if (errors.length) console.log('  errors:', errors.slice(0, 5).join(' | '));
  await page.close();
  return { big, tMain, tLoad, tMenu };
}

const stat = (xs) => { const v = [...xs].sort((a, b) => a - b); return `median ${v[v.length >> 1]} (min ${v[0]}, max ${v[v.length - 1]})`; };

try {
  await waitForServer(URL_, 40);
  const throttle = Number(opt.rtt) > 0;
  const runs = [];
  for (let i = 0; i < Number(opt.runs); i++) {
    const close = await launch();
    try {
      runs.push(await visit(`first visit${Number(opt.runs) > 1 ? ` ${i + 1}` : ''}`, throttle));
      if (Number(opt.runs) === 1) await visit('return visit', throttle);
    } finally { await close(); }
  }
  if (runs.length > 1) {
    console.log(`\n== ${runs.length} first visits${throttle ? ` (${opt.rtt} ms RTT, ${opt.mbit} Mbit/s)` : ' (local wire)'}${H2 ? ' over HTTP/2' : ''}`);
    for (const k of ['tMain', 'tLoad', 'tMenu']) console.log(`  ${{ tMain: 'main.js running', tLoad: 'page load', tMenu: 'menu shown' }[k]}: ${stat(runs.map((r) => r[k]))} ms`);
  }
} finally {
  front?.close();
  server?.kill();
}

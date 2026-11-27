// What the browser tools share (perf.js, demo.js, hitch.mjs, gibcost.mjs,
// beastparts/shoot.mjs, ...): a game server of their own, and Chromium on
// the real GPU (CLAUDE.md): the full build with hardware ANGLE, not the
// headless shell's SwiftShader, and pointer lock stubbed so the user's own
// cursor never gets trapped in the hidden window.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || 'C:/Users/dagth/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const GPU_ARGS = ['--headless=new', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'];

// --key value pairs over the defaults
export function options(opt, argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, '')] = argv[i + 1];
  return opt;
}

// Playwright isn't a dependency here: PLAYWRIGHT_DIR (or `dir`), a folder whose node_modules has it
export function loadChromium(dir = 'X:/KODE/OmniVoice-Studio') {
  return createRequire(path.join(process.env.PLAYWRIGHT_DIR || dir, 'x.js'))('playwright').chromium;
}

// launch options for the full build on hardware ANGLE (`extra`: more Chromium flags)
export const gpuLaunchOptions = (extra = []) => ({ headless: true, executablePath: CHROME, args: [...GPU_ARGS, ...extra] });

export const launchGpu = (extra = []) => loadChromium().launch(gpuLaunchOptions(extra));

// before anything in the page runs (a context or a page)
export const stubPointerLock = (target) => target.addInitScript(() => {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  Document.prototype.exitPointerLock = function () {};
});

// a page of its own on the real GPU, its errors collected (with `warnings`: those too)
async function gpuPage(browser, viewport, warnings = false) {
  const context = await browser.newContext({ viewport });
  await stubPointerLock(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || (warnings && m.type() === 'warning')) errors.push(m.text()); });
  return { page, errors };
}

// A game server on `port`. Rooms can only be made once its map library is
// loaded (20-30 s on a cold cache): libraryReady(port) waits for that.
const libraries = new Map(); // port -> a promise of the "library ready" line
export function startServer(port) {
  const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'] });
  libraries.set(port, new Promise((resolve) => {
    server.stdout.on('data', (d) => { if (/library ready/i.test(d)) resolve(); });
    server.stdout.resume();
    server.on('exit', resolve); // (the page then fails on its own)
  }));
  return server;
}
export const libraryReady = (port) => libraries.get(port) || Promise.resolve();

// A server of its own on a spare port and, once it serves `file`, a gpuPage.
// `base` is the server's URL; close() stops the browser and the server.
export async function servedGpuPage(file, viewport, warnings = false) {
  const port = 3100 + Math.floor(Math.random() * 800);
  const server = startServer(port);
  let browser = null;
  const close = async () => { await browser?.close(); server.kill(); };
  try {
    await waitForServer(`http://localhost:${port}/${file}`);
    browser = await launchGpu();
    return { base: `http://localhost:${port}`, ...(await gpuPage(browser, viewport, warnings)), close };
  } catch (e) {
    await close();
    throw e;
  }
}

// until the server just started answers
export async function waitForServer(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { await fetch(url); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
}

export async function gotoRetry(page, url, { tries = 40, ...goto } = {}) {
  for (let i = 0; ; i++) {
    try { await page.goto(url, goto); break; } catch (e) {
      if (i > tries) throw e;
      await page.waitForTimeout(250);
    }
  }
}

// the GPU the page renders with; software GL is an error (its numbers mean nothing)
export async function assertGpu(page) {
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?';
  });
  if (/swiftshader/i.test(gpu)) throw new Error('software GL: ' + gpu);
  return gpu;
}

// --throttle N: the CPU slowed N times through CDP, a stand-in for a laptop
export async function throttleCpu(cdp, rate) {
  if (Number(rate) > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(rate) });
}

// the sampling profiler, a sample every `interval` µs (started unless start is false)
export async function startProfiler(cdp, interval, start = true) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval });
  if (start) await cdp.send('Profiler.start');
}

const frameKey = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-1)[0]}:${n.callFrame.lineNumber + 1}`;

// self and inclusive time per function of a CDP CPU profile (each function
// once per sample, however deep it recurses): Maps key -> ms (or whatever
// `weight` gives a sample)
export function profileTimes(profile, key = frameKey, weight = (i) => (profile.timeDeltas[i] || 0) / 1000) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const self = new Map(), incl = new Map();
  profile.samples.forEach((id, i) => {
    const w = weight(i), k0 = key(byId.get(id));
    self.set(k0, (self.get(k0) || 0) + w);
    const seen = new Set();
    for (let x = id; x != null; x = parent.get(x)) {
      const k = key(byId.get(x));
      if (seen.has(k)) continue;
      seen.add(k);
      incl.set(k, (incl.get(k) || 0) + w);
    }
  });
  return { self, incl };
}

// the n biggest of a profileTimes Map, one '  ms  function' line each
export const topLines = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => '  ' + Math.round(v).toString().padStart(6) + '  ' + k);

// a fresh bot match from the menu: past the story, create, `bots` bots
// added, then `settle` ms for them to spawn and their shaders to compile
export async function botMatch(page, port, bots, settle) {
  await libraryReady(port);
  await gotoRetry(page, `http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForTimeout(3000);
  await page.getByText('skip the story').click({ timeout: 1000 }).catch(() => {});
  await page.click('#create-btn');
  await page.waitForFunction(() => window.__game?.running, null, { timeout: 180000 });
  await page.evaluate(([n]) => window.__game.net.send({ type: 'settings', bots: n }), [Number(bots)]);
  await page.waitForTimeout(settle);
}

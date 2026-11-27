// Writes the page's boot-fetch preloads: the big files main.js fetch()es
// before the menu shows (what the pedestal beast waits for: the guns, the
// beast parts), recorded from a real first visit and listed in
// client/index.html as <link rel="preload" as="fetch">. Without them those
// downloads start only once the whole module graph is in and main.js runs;
// with them they start with the page and use the line while the modules
// load. Only files of --min KB and up: a dozen small preloads compete with
// the modules for the line and win less (measured at 80 ms RTT over HTTP/2:
// menu 3640 -> 3310 ms with the big ones, 3440 ms with all fourteen). Run it
// again when the files main.js loads at boot change (npm test checks that
// the preloaded files exist).
//   node tools/bootpreload.mjs [--port N] [--min 256] [--check 1]   (--check: report, don't write)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gpuLaunchOptions, gotoRetry, loadChromium, options, startServer, stubPointerLock, waitForServer } from './gpubrowser.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = path.join(ROOT, 'client/index.html');
const BEGIN = '<!-- boot fetches (tools/bootpreload.mjs): the pedestal beast\'s downloads, started with the page -->';
const END = '<!-- /boot fetches -->';

const opt = options({ port: '', check: '0', min: '256' });
const port = Number(opt.port) || 3200 + Math.floor(Math.random() * 600);
const server = startServer(port);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-bootpre-'));
let ctx = null;
try {
  await waitForServer(`http://127.0.0.1:${port}/`, 60);
  ctx = await loadChromium().launchPersistentContext(profile, { ...gpuLaunchOptions(), viewport: { width: 1280, height: 720 } });
  await stubPointerLock(ctx);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const fetched = [];
  let menu = false;
  cdp.on('Network.requestWillBeSent', (e) => {
    if (menu || e.type !== 'Fetch') return;
    const url = new URL(e.request.url);
    // (only plain files of the client's: not /bspdata, which is the map the menu's form picked)
    if (url.origin === `http://127.0.0.1:${port}` && !url.search && fs.existsSync(path.join(ROOT, 'client', url.pathname)) && !fetched.includes(url.pathname)) fetched.push(url.pathname);
  });
  // the page without its current preloads (main.js's fetch()es would reuse them, unseen)
  await page.route(`http://127.0.0.1:${port}/`, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(new RegExp(`${BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END}`), '');
    const headers = { ...res.headers() };
    delete headers['content-encoding'];
    delete headers['content-length'];
    await route.fulfill({ response: res, body, headers });
  });
  await gotoRetry(page, `http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('boot')?.classList.contains('out') || !document.getElementById('boot'), null, { timeout: 180000, polling: 50 });
  menu = true;
  if (!fetched.length) throw new Error('no boot fetches seen: is the page booting?');
  const kb = (u) => Math.round(fs.statSync(path.join(ROOT, 'client', u)).size / 1024);
  console.log(`boot fetches before the menu (${fetched.length}):\n${fetched.map((u) => `  ${String(kb(u)).padStart(6)} KB  ${u}`).join('\n')}`);
  const big = fetched.filter((u) => kb(u) >= Number(opt.min));
  console.log(`preloaded (${opt.min} KB and up): ${big.join(' ')}`);

  const html = fs.readFileSync(PAGE, 'utf8');
  const eol = html.includes('\r\n') ? '\r\n' : '\n'; // (as the file has them)
  const block = [BEGIN, ...big.map((u) => `<link rel="preload" href="${u}" as="fetch" crossorigin>`), END].join(eol);
  const at = html.indexOf(BEGIN), end = html.indexOf(END);
  const next = at >= 0 && end > at ? html.slice(0, at) + block + html.slice(end + END.length) : html.replace('<link rel="stylesheet" href="style.css">', `${block}${eol}<link rel="stylesheet" href="style.css">`);
  if (next === html) console.log('index.html is up to date');
  else if (opt.check === '1') { console.log('index.html is out of date: run without --check'); process.exitCode = 1; }
  else { fs.writeFileSync(PAGE, next); console.log('index.html updated'); }
} finally {
  await ctx?.close();
  server.kill();
  fs.rmSync(profile, { recursive: true, force: true });
}

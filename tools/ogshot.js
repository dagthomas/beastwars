// The social share image (client/og-image.jpg) from client/ogshot.html.
//
//   node tools/ogshot.js <out.jpg|out.png> [query]      one shot
//   node tools/ogshot.js --seeds 1-12 <outPrefix> [query]   candidates <outPrefix><seed>.png
//
// query is extra ogshot.html params, e.g. "seed=7&map=bsp:cpm22:all".
// Expects a Beastwars server on BEASTWARS_URL (default http://127.0.0.1:3124)
// and Playwright (PLAYWRIGHT_DIR: a folder whose node_modules has it).
import path from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const base = process.env.BEASTWARS_URL || 'http://127.0.0.1:3124';
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || process.cwd(), 'x.js'));
const { chromium } = require('playwright');

let jobs;
if (args[0] === '--seeds') {
  const [a, b] = args[1].split('-').map(Number);
  jobs = [];
  for (let s = a; s <= (b ?? a); s++) jobs.push({ file: `${args[2]}${s}.png`, query: `seed=${s}${args[3] ? '&' + args[3] : ''}` });
} else jobs = [{ file: args[0], query: args[1] || '' }];

const browser = await chromium.launch({ headless: true, args: ['--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.addInitScript(() => { Element.prototype.requestPointerLock = () => {}; });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
for (const { file, query } of jobs) {
  await page.goto(`${base}/ogshot.html?${query}`);
  try {
    await page.waitForFunction(() => window.shotReady, null, { timeout: 180000 });
  } catch (e) {
    console.log(file, 'failed:', e.message.split('\n')[0]);
    continue;
  }
  const jpeg = file.endsWith('.jpg');
  await page.screenshot({ path: file, type: jpeg ? 'jpeg' : 'png', ...(jpeg ? { quality: 86 } : {}) });
  console.log(file, JSON.stringify(await page.evaluate(() => window.shotInfo)));
}
await browser.close();

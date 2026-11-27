// Screenshots of an arena in the Beastwars renderer (client/mapview.html).
//
//   node tools/mapgen/shoot.js <pack> <outPrefix> x,y,z,yaw,pitch [...]
//
// Expects a Beastwars server on BEASTWARS_URL (default http://127.0.0.1:3124)
// and Playwright (PLAYWRIGHT_DIR: a folder whose node_modules has it).
import path from 'node:path';
import { createRequire } from 'node:module';

const [pack, out, ...cams] = process.argv.slice(2);
const base = process.env.BEASTWARS_URL || 'http://127.0.0.1:3124';
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || process.cwd(), 'x.js'));
const { chromium } = require('playwright');

// wait for the server's map library to have converted the pack
for (let i = 0; i < 120; i++) {
  const r = await fetch(`${base}/bspdata/${pack}.bwm`, { method: 'HEAD' }).catch(() => null);
  if (r?.ok) break;
  await new Promise((res) => setTimeout(res, 1000));
}
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.addInitScript(() => { Element.prototype.requestPointerLock = () => {}; });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`${base}/mapview.html?map=bsp:${pack}:all&cam=${cams[0]}`);
await page.waitForFunction(() => window.mapReady, null, { timeout: 180000 });
for (const [k, c] of cams.entries()) {
  await page.evaluate((v) => window.setCam(...v.split(',').map(Number)), c);
  await page.waitForTimeout(700);
  const file = `${out}_${k}.png`;
  await page.screenshot({ path: file });
  console.log(file, c);
}
await browser.close();
